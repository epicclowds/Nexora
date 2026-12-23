package dev.mnm.paper.api;

import org.bukkit.plugin.Plugin;

/**
 * Public API for chat plugins that do not (only) use Paper's chat event, for
 * example channel or cross-server chat. Obtain it from Bukkit's services manager:
 *
 * <pre>{@code
 * ChatLogApi api = Bukkit.getServicesManager().load(ChatLogApi.class);
 * if (api != null) {
 *     api.handleChat(this); // this plugin reports every message itself
 *     api.report(this, ChatLogEntry.builder(player.getUniqueId(), player.getName(), text)
 *             .channel("trade")
 *             .scope(ChatLogEntry.Scope.GLOBAL)
 *             .build());
 * }
 * }</pre>
 *
 * All methods are thread-safe and never block. Nothing is recorded while chat
 * logging is disabled in the dashboard. Do not report private messages.
 */
public interface ChatLogApi {

    /** Whether chat logging is currently enabled for this server. */
    boolean isEnabled();

    /** Records one message. Report each message once, on the server where it was sent. */
    void report(Plugin integration, ChatLogEntry entry);

    /**
     * Declares that {@code integration} reports all chat of this server: Nexora stops
     * recording Paper's chat event while that plugin is enabled, so messages the
     * plugin cancels and sends itself are not logged twice.
     */
    void handleChat(Plugin integration);
}
