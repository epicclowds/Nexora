package dev.mnm.paper;

import dev.mnm.paper.api.ChatLogApi;
import dev.mnm.paper.api.ChatLogEntry;
import dev.mnm.plugin.log.ActivityLog;
import dev.mnm.plugin.log.ActivityLog.ChatStatus;
import dev.mnm.plugin.log.ActivityLog.CommandStatus;
import dev.mnm.plugin.log.ActivityLog.Executor;
import io.papermc.paper.event.player.AsyncChatEvent;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.command.CommandSender;
import org.bukkit.command.ConsoleCommandSender;
import org.bukkit.command.RemoteConsoleCommandSender;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.server.RemoteServerCommandEvent;
import org.bukkit.event.server.ServerCommandEvent;
import org.bukkit.plugin.Plugin;

/**
 * Observes chat and commands after every other plugin (MONITOR) and hands them
 * to the {@link ActivityLog}. Only the event itself and the sender's name and
 * UUID are read, so it is safe on async chat threads and Folia region threads.
 */
final class ActivityLogListener implements Listener, ChatLogApi {
    private final ActivityLog log;
    private final Set<Plugin> chatHandlers = ConcurrentHashMap.newKeySet();
    /** For the self-test: the command events reach this listener on the running server. */
    private volatile String lastServerCommandName;

    ActivityLogListener(ActivityLog log) {
        this.log = log;
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onChat(AsyncChatEvent event) {
        if (!log.policy().chat() || chatHandlers.stream().anyMatch(Plugin::isEnabled)) return;
        Player player = event.getPlayer();
        log.chat(player.getUniqueId(), player.getName(), plain(event.message()), plain(event.originalMessage()),
                event.isCancelled() ? ChatStatus.CANCELLED : ChatStatus.PROCESSED, null, null, null);
    }

    /** The server does not report what a command did, only that it was sent. */
    @EventHandler(priority = EventPriority.MONITOR)
    public void onPlayerCommand(PlayerCommandPreprocessEvent event) {
        Player player = event.getPlayer();
        log.command(Executor.PLAYER, player.getUniqueId(), player.getName(), event.getMessage(), status(event.isCancelled()));
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onServerCommand(ServerCommandEvent event) {
        serverCommand(event.getSender(), event instanceof RemoteServerCommandEvent, event.getCommand(), event.isCancelled());
    }

    void serverCommand(CommandSender sender, boolean remoteEvent, String command, boolean cancelled) {
        // RCON fires RemoteServerCommandEvent. Command blocks can run every tick and are not logged.
        boolean remote = remoteEvent || sender instanceof RemoteConsoleCommandSender;
        if (!remote && !(sender instanceof ConsoleCommandSender)) return;
        lastServerCommandName = command.strip().split("\\s+", 2)[0];
        log.command(remote ? Executor.REMOTE : Executor.CONSOLE, null, remote ? "RCON" : "CONSOLE", command, status(cancelled));
    }

    private static CommandStatus status(boolean cancelled) {
        return cancelled ? CommandStatus.DENIED : CommandStatus.UNKNOWN;
    }

    static String plain(Component component) {
        return PlainTextComponentSerializer.plainText().serialize(component);
    }

    String lastServerCommandName() {
        return lastServerCommandName;
    }

    // ── ChatLogApi ──────────────────────────────────────────────

    @Override
    public boolean isEnabled() {
        return log.policy().chat();
    }

    @Override
    public void report(Plugin integration, ChatLogEntry entry) {
        log.chat(entry.player(), entry.username(), entry.message(), entry.originalMessage(), ChatStatus.valueOf(entry.status().name()),
                entry.channel(), entry.scope() == null ? null : entry.scope().name(), integration.getName());
    }

    @Override
    public void handleChat(Plugin integration) {
        chatHandlers.removeIf(p -> !p.isEnabled());
        chatHandlers.add(integration);
    }
}
