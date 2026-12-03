package dev.mnm.paper;

import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerGameModeChangeEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/**
 * Game modes of online players, captured in their own events (which run on
 * the thread owning the player). Heartbeats read this thread-safe copy instead
 * of touching player objects from another region.
 */
final class PlayerStates implements Listener {
    private final Map<UUID, String> gameModes = new ConcurrentHashMap<>();

    Map<UUID, String> gameModes() {
        return gameModes;
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onJoin(PlayerJoinEvent event) {
        gameModes.put(event.getPlayer().getUniqueId(), event.getPlayer().getGameMode().name());
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onGameMode(PlayerGameModeChangeEvent event) {
        gameModes.put(event.getPlayer().getUniqueId(), event.getNewGameMode().name());
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onQuit(PlayerQuitEvent event) {
        gameModes.remove(event.getPlayer().getUniqueId());
    }
}
