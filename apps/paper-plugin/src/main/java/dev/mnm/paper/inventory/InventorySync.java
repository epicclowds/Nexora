package dev.mnm.paper.inventory;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import dev.mnm.paper.scheduler.Tasks;
import dev.mnm.plugin.BackendClient;
import dev.mnm.plugin.cloud.InstancePolicy;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BooleanSupplier;
import java.util.function.Supplier;
import org.bukkit.Bukkit;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.Inventory;
import org.slf4j.Logger;

/**
 * Inventory and Ender Chest synchronisation.
 *
 * <p>Snapshots are sent on join, on quit, periodically and on request. Edits
 * from the dashboard arrive as revisions of per-slot compare-and-set changes
 * ({@link InventoryEditor}): every slot must still hold the expected item or
 * the whole revision is rejected as a conflict. Every read and write of a
 * player's inventory runs on the thread that owns the player (Paper: main
 * thread; Folia/Canvas: the player's region), so the player cannot change the
 * inventory in between – items can neither be duplicated nor lost.
 *
 * <p>Results are reported with retries; a revision that was applied but not yet
 * acknowledged is never applied again (its result is re-sent instead), and a
 * revision is never scheduled twice while it is in flight.
 *
 * <p>Group policies (cloud): READ_ONLY / EXTERNAL groups only send snapshots and
 * refuse edits; DISABLED groups send nothing.
 */
public final class InventorySync implements Listener {
    static final int INVENTORY_SIZE = 41;
    static final int ENDER_CHEST_SIZE = 27;

    private final Tasks tasks;
    private final BooleanSupplier enabled;
    private final BackendClient client;
    private final BooleanSupplier syncInventory;
    private final BooleanSupplier syncEnderChest;
    private final Supplier<InstancePolicy.Snapshot> policy;
    private final Logger logger;
    private final AtomicBoolean polling = new AtomicBoolean();
    /** Results not yet acknowledged by the backend (revision id → result body). */
    private final Map<String, JsonObject> unacknowledged = new ConcurrentHashMap<>();
    /** Revisions scheduled on a player's thread and not finished yet. */
    private final Set<String> inFlight = ConcurrentHashMap.newKeySet();

    public InventorySync(Tasks tasks, BooleanSupplier enabled, BackendClient client, BooleanSupplier syncInventory, BooleanSupplier syncEnderChest, Supplier<InstancePolicy.Snapshot> policy, Logger logger) {
        this.tasks = tasks;
        this.enabled = enabled;
        this.client = client;
        this.syncInventory = syncInventory;
        this.syncEnderChest = syncEnderChest;
        this.policy = policy;
        this.logger = logger;
    }

    // ── Snapshots ─────────────────────────────────────────────────

    /** Player's thread only. */
    JsonObject snapshot(Player player) {
        JsonObject entry = new JsonObject();
        entry.addProperty("uuid", player.getUniqueId().toString());
        if (syncInventory.getAsBoolean()) entry.add("inventory", ItemCodec.container(player.getInventory(), INVENTORY_SIZE));
        if (syncEnderChest.getAsBoolean()) entry.add("enderChest", ItemCodec.container(player.getEnderChest(), ENDER_CHEST_SIZE));
        return entry;
    }

    /** Periodic snapshots of all online players (any thread): each is taken on the player's own thread. */
    public void snapshotAll() {
        if (!active()) return;
        snapshotOnOwners(List.copyOf(Bukkit.getOnlinePlayers()));
    }

    private void snapshotOnOwners(Collection<? extends Player> players) {
        if (players.isEmpty()) return;
        ConcurrentLinkedQueue<JsonObject> collected = new ConcurrentLinkedQueue<>();
        AtomicInteger remaining = new AtomicInteger(players.size());
        Runnable done = () -> {
            if (remaining.decrementAndGet() == 0 && !collected.isEmpty()) send(new ArrayList<>(collected));
        };
        for (Player player : players) {
            boolean scheduled = tasks.entity(player, () -> {
                if (player.isOnline()) collected.add(snapshot(player));
                done.run();
            }, done);
            if (!scheduled) done.run();
        }
    }

    private void send(List<JsonObject> players) {
        for (int i = 0; i < players.size(); i += 50) {
            JsonArray chunk = new JsonArray();
            players.subList(i, Math.min(players.size(), i + 50)).forEach(chunk::add);
            JsonObject body = new JsonObject();
            body.addProperty("capturedAt", System.currentTimeMillis());
            body.add("players", chunk);
            client.post("/api/plugin/v1/inventories", body).exceptionally(error -> {
                logger.debug("Inventory snapshot upload failed: {}", error.getMessage());
                return null;
            });
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onJoin(PlayerJoinEvent event) {
        if (!active()) return;
        Player player = event.getPlayer();
        // One tick later the inventory is fully loaded.
        tasks.entityLater(player, 1, () -> {
            if (player.isOnline()) send(List.of(snapshot(player)));
        }, () -> {});
    }

    /** Runs on the player's thread (the event is fired there). */
    @EventHandler(priority = EventPriority.MONITOR)
    public void onQuit(PlayerQuitEvent event) {
        if (!active()) return;
        send(List.of(snapshot(event.getPlayer())));
    }

    private boolean active() {
        return policy.get().inventorySnapshots() && (syncInventory.getAsBoolean() || syncEnderChest.getAsBoolean());
    }

    // ── Pending edits ─────────────────────────────────────────────

    /** Called every few seconds (any thread). */
    public void poll() {
        if (!client.hasCredentials() || !polling.compareAndSet(false, true)) return;
        // Re-send results the backend has not acknowledged yet before fetching new work.
        unacknowledged.forEach(this::report);
        if (!active()) {
            polling.set(false);
            return;
        }
        client.get("/api/plugin/v1/inventories/pending").whenComplete((body, error) -> {
            polling.set(false);
            if (error != null || !enabled.getAsBoolean()) return;
            handle(body);
        });
    }

    /** Any thread: every player-related step is scheduled on that player's thread. */
    private void handle(JsonObject body) {
        List<Player> requested = new ArrayList<>();
        for (JsonElement id : body.getAsJsonArray("snapshotRequests")) {
            Player player = Bukkit.getPlayer(UUID.fromString(id.getAsString()));
            if (player != null) requested.add(player);
        }
        snapshotOnOwners(requested);
        boolean editable = policy.get().inventoryEditable();
        for (JsonElement revision : body.getAsJsonArray("revisions")) {
            JsonObject r = revision.getAsJsonObject();
            String id = r.get("id").getAsString();
            if (unacknowledged.containsKey(id) || !inFlight.add(id)) continue;
            Player player = Bukkit.getPlayer(UUID.fromString(r.get("playerUuid").getAsString()));
            if (player == null) {
                inFlight.remove(id); // left meanwhile: stays pending until the next join
                continue;
            }
            boolean scheduled = tasks.entity(player, () -> {
                try {
                    apply(r, player, editable);
                } finally {
                    inFlight.remove(id);
                }
            }, () -> inFlight.remove(id));
            if (!scheduled) inFlight.remove(id);
        }
    }

    /** Player's thread: validates every slot, then applies all changes or none. */
    private void apply(JsonObject revision, Player player, boolean editable) {
        String id = revision.get("id").getAsString();
        if (!player.isOnline()) return;
        boolean enderChest = "ENDER_CHEST".equals(revision.get("kind").getAsString());
        if (!tasks.ownsEntity(player)) {
            // Never touch an inventory from a thread that does not own the player.
            logger.error("Inventory revision {} was not run on the thread owning {}; skipped (it stays pending).", id, player.getName());
            return;
        }
        if (!editable) {
            finish(id, "REJECTED", "Inventories of this server group are read-only in Nexora", null, player, enderChest);
            return;
        }
        if (!(enderChest ? syncEnderChest : syncInventory).getAsBoolean()) {
            finish(id, "REJECTED", (enderChest ? "Ender Chest" : "Inventory") + " synchronisation is disabled on this server", null, player, enderChest);
            return;
        }
        Inventory inventory = enderChest ? player.getEnderChest() : player.getInventory();
        InventoryEditor.Result result = InventoryEditor.apply(inventory, enderChest ? ENDER_CHEST_SIZE : INVENTORY_SIZE, revision.getAsJsonArray("changes"));
        if ("APPLIED".equals(result.status())) {
            player.updateInventory();
            logger.info("Applied inventory revision {} for {} ({} slot(s))", id, player.getName(), result.appliedFps().size());
        }
        finish(id, result.status(), result.message(), result.appliedFps(), player, enderChest);
    }

    /** Player's thread (reads the resulting inventory for the snapshot). */
    private void finish(String revisionId, String status, String message, JsonObject appliedFps, Player player, boolean enderChest) {
        JsonObject result = new JsonObject();
        result.addProperty("status", status);
        if (message != null) result.addProperty("message", message.length() > 500 ? message.substring(0, 500) : message);
        if (appliedFps != null) result.add("appliedFps", appliedFps);
        result.add("snapshot", ItemCodec.container(enderChest ? player.getEnderChest() : player.getInventory(), enderChest ? ENDER_CHEST_SIZE : INVENTORY_SIZE));
        if (!"APPLIED".equals(status)) logger.warn("Inventory revision {} for {}: {} ({})", revisionId, player.getName(), status, message);
        unacknowledged.put(revisionId, result);
        report(revisionId, result);
    }

    private void report(String revisionId, JsonObject result) {
        client.post("/api/plugin/v1/inventories/revisions/" + revisionId + "/result", result)
                .thenAccept(ok -> unacknowledged.remove(revisionId))
                .exceptionally(error -> {
                    logger.debug("Reporting inventory revision {} failed, will retry: {}", revisionId, error.getMessage());
                    return null;
                });
    }

    /** Results still waiting for an acknowledgement (re-sent on shutdown). */
    public void reportPending() {
        unacknowledged.forEach(this::report);
    }
}
