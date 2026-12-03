package dev.mnm.paper;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import dev.mnm.paper.scheduler.Tasks;
import dev.mnm.plugin.BackendConnector;
import dev.mnm.plugin.ProcessMetrics;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.bukkit.Bukkit;
import org.bukkit.plugin.Plugin;

final class PaperPlatform implements BackendConnector.Platform {
    private final Plugin plugin;
    private final Tasks tasks;
    private final ServerSoftware software;
    private final PlayerStates players;

    PaperPlatform(Plugin plugin, Tasks tasks, ServerSoftware software, PlayerStates players) {
        this.plugin = plugin;
        this.tasks = tasks;
        this.software = software;
        this.players = players;
    }

    @Override
    public String type() {
        return "PAPER";
    }

    @Override
    public String platformVersion() {
        return Bukkit.getName() + " " + Bukkit.getVersion();
    }

    @Override
    public String minecraftVersion() {
        return Bukkit.getMinecraftVersion();
    }

    @Override
    public String software() {
        return software.name();
    }

    @Override
    public String softwareVersion() {
        return software.version();
    }

    @Override
    public boolean regionThreading() {
        return software.regionThreading();
    }

    /**
     * Server-wide values are read on the global thread (Paper: main thread).
     * Player state comes from {@link PlayerStates}, so no player is touched
     * from a thread that does not own it.
     */
    @Override
    public CompletableFuture<JsonObject> heartbeat() {
        CompletableFuture<JsonObject> future = new CompletableFuture<>();
        if (!plugin.isEnabled()) {
            future.completeExceptionally(new IllegalStateException("plugin disabled"));
            return future;
        }
        try {
            tasks.global(() -> {
                try {
                    future.complete(snapshot());
                } catch (RuntimeException e) {
                    future.completeExceptionally(e);
                }
            });
        } catch (RuntimeException e) {
            future.completeExceptionally(e);
        }
        // A stopping server may never run the task; the heartbeat then fails instead of hanging.
        return future.orTimeout(10, TimeUnit.SECONDS);
    }

    private JsonObject snapshot() {
        JsonObject body = new JsonObject();
        body.addProperty("onlinePlayers", Bukkit.getOnlinePlayers().size());
        body.addProperty("maxPlayers", Bukkit.getMaxPlayers());
        // Folia/Canvas tick every region separately: there is no server-wide TPS/MSPT to report.
        if (!software.regionThreading()) {
            double tps = Bukkit.getTPS()[0];
            body.addProperty("tps", Math.round(Math.min(tps, 1000) * 100) / 100.0);
            body.addProperty("mspt", Math.round(Bukkit.getAverageTickTime() * 100) / 100.0);
        }
        JsonArray list = new JsonArray();
        for (Map.Entry<UUID, String> entry : players.gameModes().entrySet()) {
            JsonObject p = new JsonObject();
            p.addProperty("uuid", entry.getKey().toString());
            p.addProperty("gamemode", entry.getValue());
            list.add(p);
        }
        body.add("players", list);
        ProcessMetrics.addTo(body);
        return body;
    }
}
