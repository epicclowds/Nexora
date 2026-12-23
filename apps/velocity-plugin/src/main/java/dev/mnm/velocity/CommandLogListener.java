package dev.mnm.velocity;

import com.velocitypowered.api.command.CommandResult;
import com.velocitypowered.api.command.CommandSource;
import com.velocitypowered.api.event.Subscribe;
import com.velocitypowered.api.event.command.CommandExecuteEvent;
import com.velocitypowered.api.event.command.PostCommandInvocationEvent;
import com.velocitypowered.api.proxy.ConsoleCommandSource;
import com.velocitypowered.api.proxy.Player;
import dev.mnm.plugin.log.ActivityLog;
import dev.mnm.plugin.log.ActivityLog.CommandStatus;
import dev.mnm.plugin.log.ActivityLog.Executor;

/**
 * Logs commands handled by the proxy and commands denied by proxy plugins.
 * Commands forwarded to a backend server are logged there, so nothing appears twice.
 */
final class CommandLogListener {
    private final ActivityLog log;

    CommandLogListener(ActivityLog log) {
        this.log = log;
    }

    /** Runs last: other plugins have decided by then. */
    @Subscribe(priority = Short.MIN_VALUE)
    public void onExecute(CommandExecuteEvent event) {
        CommandExecuteEvent.CommandResult result = event.getResult();
        if (result.isAllowed() || result.isForwardToServer()) return;
        boolean byPlugin = event.getCommandSource() instanceof Player && event.getInvocationInfo().source() == CommandExecuteEvent.Source.API;
        record(event.getCommandSource(), byPlugin, event.getCommand(), CommandStatus.DENIED);
    }

    @Subscribe
    public void onInvoked(PostCommandInvocationEvent event) {
        if (event.getResult() == CommandResult.FORWARDED) return;
        // EXECUTED means the handler ran, not that the action succeeded.
        record(event.getCommandSource(), false, event.getCommand(), event.getResult() == CommandResult.EXECUTED ? CommandStatus.HANDLED : CommandStatus.FAILED);
    }

    private void record(CommandSource source, boolean byPlugin, String command, CommandStatus status) {
        if (source instanceof Player player) log.command(byPlugin ? Executor.PLUGIN : Executor.PLAYER, player.getUniqueId(), player.getUsername(), command, status);
        else if (source instanceof ConsoleCommandSource) log.command(Executor.CONSOLE, null, "CONSOLE", command, status);
        else log.command(Executor.PLUGIN, null, null, command, status);
    }
}
