package dev.mnm.paper.stats;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import dev.mnm.plugin.BackendClient;
import dev.mnm.paper.scheduler.Tasks;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedDeque;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Deque;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.Statistic;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerQuitEvent;
import org.slf4j.Logger;

/**
 * Reads Minecraft's built-in per-player statistics and sends them to the
 * backend as absolute values (idempotent: a retried or repeated upload never
 * counts anything twice). A round is driven by the global thread and spread
 * over ticks ({@link #PLAYERS_PER_TICK} players each); every player is read on
 * the thread that owns them (Paper: main thread, Folia/Canvas: their region),
 * so no region thread does more than a few players' work. HTTP calls are asynchronous. Values that are zero are
 * omitted (the backend treats "absent" as "not collected or zero").
 */
public final class StatisticsCollector implements Listener {
    static final int PLAYERS_PER_TICK = 4;
    private static final int PLAYERS_PER_REQUEST = 50;

    private static final List<Statistic> MOVEMENT = List.of(
            Statistic.WALK_ONE_CM, Statistic.SPRINT_ONE_CM, Statistic.CROUCH_ONE_CM, Statistic.SWIM_ONE_CM, Statistic.FLY_ONE_CM,
            Statistic.AVIATE_ONE_CM, Statistic.BOAT_ONE_CM, Statistic.MINECART_ONE_CM, Statistic.HORSE_ONE_CM, Statistic.JUMP);
    private static final List<Statistic> COMBAT = List.of(
            Statistic.PLAYER_KILLS, Statistic.MOB_KILLS, Statistic.DEATHS, Statistic.DAMAGE_DEALT, Statistic.DAMAGE_TAKEN);
    private static final List<Statistic> GENERAL = List.of(Statistic.FISH_CAUGHT, Statistic.PLAY_ONE_MINUTE);

    private final BackendClient client;
    private final ActivityTracker activity;
    private final java.util.function.Supplier<Set<String>> categories;
    private final java.util.function.BooleanSupplier enabled;
    private final Logger logger;
    private final List<Material> blocks;
    private final List<Material> items;
    private final List<EntityType> mobs;

    private final Tasks tasks;
    private final Deque<UUID> queue = new ConcurrentLinkedDeque<>();
    private final Queue<JsonObject> collected = new ConcurrentLinkedQueue<>();
    /** Snapshots scheduled on players' threads and not finished yet. */
    private final AtomicInteger outstanding = new AtomicInteger();

    public StatisticsCollector(Tasks tasks, BackendClient client, ActivityTracker activity, java.util.function.Supplier<Set<String>> categories, java.util.function.BooleanSupplier enabled, Logger logger) {
        this.tasks = tasks;
        this.client = client;
        this.activity = activity;
        this.categories = categories;
        this.enabled = enabled;
        this.logger = logger;
        this.blocks = Arrays.stream(Material.values()).filter(m -> !m.isLegacy() && m.isBlock() && !m.isAir()).toList();
        this.items = Arrays.stream(Material.values()).filter(m -> !m.isLegacy() && m.isItem() && !m.isAir()).toList();
        this.mobs = Arrays.stream(EntityType.values()).filter(e -> e.isAlive() && e != EntityType.PLAYER && e.getKey() != null).toList();
    }

    /** Starts a new collection round (global thread). Ignored while a round is still running. */
    public void startRound() {
        if (!enabled.getAsBoolean() || !queue.isEmpty() || outstanding.get() > 0) return;
        Bukkit.getOnlinePlayers().forEach(p -> queue.add(p.getUniqueId()));
    }

    /** Called every tick on the global thread: schedules a few players, sends when the round is complete. */
    public void tick() {
        for (int i = 0; i < PLAYERS_PER_TICK && !queue.isEmpty(); i++) {
            Player player = Bukkit.getPlayer(queue.poll());
            if (player == null) continue;
            outstanding.incrementAndGet();
            boolean scheduled = tasks.entity(player, () -> {
                try {
                    if (player.isOnline()) collected.add(snapshot(player));
                } finally {
                    outstanding.decrementAndGet();
                }
            }, outstanding::decrementAndGet);
            if (!scheduled) outstanding.decrementAndGet();
        }
        if (queue.isEmpty() && outstanding.get() == 0 && !collected.isEmpty()) {
            List<JsonObject> round = new ArrayList<>();
            for (JsonObject entry; (entry = collected.poll()) != null; ) round.add(entry);
            send(round);
        }
    }

    /** Final values when a player leaves this server (the event runs on the player's thread). */
    @EventHandler(priority = EventPriority.MONITOR)
    public void onQuit(PlayerQuitEvent event) {
        if (!enabled.getAsBoolean()) return;
        send(List.of(snapshot(event.getPlayer())));
    }

    /** Player's thread only (reads statistics and persistent data). */
    JsonObject snapshot(Player player) {
        activity.flush(player);
        JsonObject stats = new JsonObject();
        Set<String> categories = this.categories.get();
        if (categories.contains("movement")) MOVEMENT.forEach(s -> put(stats, "custom:" + s.getKey(), player.getStatistic(s)));
        if (categories.contains("combat")) {
            COMBAT.forEach(s -> put(stats, "custom:" + s.getKey(), player.getStatistic(s)));
            for (EntityType mob : mobs) put(stats, "killed:" + mob.getKey(), safe(() -> player.getStatistic(Statistic.KILL_ENTITY, mob)));
        }
        if (categories.contains("blocks")) {
            long mined = 0;
            long placed = 0;
            for (Material block : blocks) {
                int m = safe(() -> player.getStatistic(Statistic.MINE_BLOCK, block));
                mined += m;
                put(stats, "mined:" + block.getKey(), m);
                if (block.isItem()) {
                    // Placing a block counts as "using" its item.
                    int p = safe(() -> player.getStatistic(Statistic.USE_ITEM, block));
                    placed += p;
                    put(stats, "placed:" + block.getKey(), p);
                }
            }
            put(stats, "mnm:blocks_mined", mined);
            put(stats, "mnm:blocks_placed", placed);
        }
        if (categories.contains("general")) {
            GENERAL.forEach(s -> put(stats, "custom:" + s.getKey(), player.getStatistic(s)));
            long crafted = 0;
            long used = 0;
            for (Material item : items) {
                crafted += safe(() -> player.getStatistic(Statistic.CRAFT_ITEM, item));
                used += safe(() -> player.getStatistic(Statistic.USE_ITEM, item));
            }
            put(stats, "mnm:items_crafted", crafted);
            put(stats, "mnm:items_used", used);
            put(stats, "mnm:active_time", activity.activeSeconds(player));
            put(stats, "mnm:afk_time", activity.afkSeconds(player));
            put(stats, "mnm:chat_messages", activity.chatMessages(player));
            put(stats, "mnm:xp_gained", activity.xpGained(player));
        }
        JsonObject entry = new JsonObject();
        entry.addProperty("uuid", player.getUniqueId().toString());
        entry.add("stats", stats);
        return entry;
    }

    private void send(List<JsonObject> players) {
        long capturedAt = System.currentTimeMillis();
        for (int i = 0; i < players.size(); i += PLAYERS_PER_REQUEST) {
            JsonArray chunk = new JsonArray();
            players.subList(i, Math.min(players.size(), i + PLAYERS_PER_REQUEST)).forEach(chunk::add);
            JsonObject body = new JsonObject();
            body.addProperty("capturedAt", capturedAt);
            body.add("players", chunk);
            // Absolute values: a failed upload is simply superseded by the next round.
            client.post("/api/plugin/v1/statistics", body).exceptionally(error -> {
                logger.debug("Statistics upload failed: {}", error.getMessage());
                return null;
            });
        }
    }

    private static void put(JsonObject stats, String key, long value) {
        if (value > 0) stats.addProperty(key, value);
    }

    /** Some statistic/material combinations are rejected by the server (e.g. technical blocks). */
    private static int safe(java.util.function.IntSupplier read) {
        try {
            return read.getAsInt();
        } catch (IllegalArgumentException e) {
            return 0;
        }
    }
}
