package dev.mnm.paper;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import dev.mnm.paper.api.ChatLogEntry;
import dev.mnm.plugin.log.ActivityLog;
import io.papermc.paper.chat.ChatRenderer;
import io.papermc.paper.event.player.AsyncChatEvent;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicBoolean;
import net.kyori.adventure.text.Component;
import org.bukkit.command.BlockCommandSender;
import org.bukkit.command.ConsoleCommandSender;
import org.bukkit.command.RemoteConsoleCommandSender;
import org.bukkit.entity.Player;
import org.bukkit.plugin.Plugin;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;

/** Capture logic with real Paper events; the interfaces are answered by small proxies. */
class ActivityLogListenerTest {
    private static final UUID STEVE = UUID.fromString("069a79f4-44e9-4726-a5be-fca90e38aaf5");
    private final List<JsonObject> sent = new ArrayList<>();
    private final ActivityLog log = new ActivityLog(body -> {
        sent.add(body);
        return CompletableFuture.completedFuture(new JsonObject());
    }, LoggerFactory.getLogger("test"));
    private final ActivityLogListener listener = new ActivityLogListener(log);

    @SuppressWarnings("unchecked")
    private static <T> T proxy(Class<T> type, AtomicBoolean enabled) {
        return (T) Proxy.newProxyInstance(type.getClassLoader(), new Class<?>[] {type}, (self, method, args) -> switch (method.getName()) {
            case "getUniqueId" -> STEVE;
            case "getName" -> "Steve";
            case "isEnabled" -> enabled.get();
            case "hashCode" -> System.identityHashCode(self);
            case "equals" -> self == args[0];
            case "toString" -> type.getSimpleName();
            default -> null;
        });
    }

    private static <T> T proxy(Class<T> type) {
        return proxy(type, new AtomicBoolean(true));
    }

    private static AsyncChatEvent chat(String original, String message, boolean cancelled) {
        AsyncChatEvent event = new AsyncChatEvent(true, proxy(Player.class), new HashSet<>(), ChatRenderer.defaultRenderer(), Component.text(message), Component.text(original), null);
        event.setCancelled(cancelled);
        return event;
    }

    private JsonArray flush(String kind) {
        sent.clear();
        log.flush();
        return sent.isEmpty() ? new JsonArray() : sent.getFirst().getAsJsonArray(kind);
    }

    private void enable() {
        log.accept(JsonParser.parseString("{\"logging\":{\"chat\":{\"enabled\":true,\"recordCancelled\":true,\"maxLength\":256},\"commands\":{\"enabled\":true,\"recordAllowed\":true,\"recordDenied\":true,\"argumentPolicy\":\"APPROVED_ONLY\",\"full\":[\"ban\"]}}}").getAsJsonObject());
    }

    @Test
    void capturesPlainModifiedAndCancelledChat() {
        listener.onChat(chat("too early", "too early", false));
        enable();
        listener.onChat(chat("hello", "hello", false));
        listener.onChat(chat("bad word", "*** word", false));
        listener.onChat(chat("muted", "muted", true));
        JsonArray chat = flush("chat");
        assertEquals(3, chat.size());
        assertEquals("PROCESSED", chat.get(0).getAsJsonObject().get("status").getAsString());
        assertFalse(chat.get(0).getAsJsonObject().has("original"));
        assertEquals("bad word", chat.get(1).getAsJsonObject().get("original").getAsString());
        assertEquals("*** word", chat.get(1).getAsJsonObject().get("message").getAsString());
        assertEquals("CANCELLED", chat.get(2).getAsJsonObject().get("status").getAsString());
        assertEquals(STEVE.toString(), chat.get(2).getAsJsonObject().get("uuid").getAsString());
    }

    @Test
    void chatPluginsCanTakeOver() {
        enable();
        AtomicBoolean pluginEnabled = new AtomicBoolean(true);
        Plugin plugin = proxy(Plugin.class, pluginEnabled);
        listener.handleChat(plugin);
        listener.onChat(chat("hello", "hello", true));
        listener.report(plugin, ChatLogEntry.builder(STEVE, "Steve", "hello").channel("trade").scope(ChatLogEntry.Scope.LOCAL).build());
        JsonArray chat = flush("chat");
        assertEquals(1, chat.size());
        assertEquals("trade", chat.get(0).getAsJsonObject().get("channel").getAsString());
        assertEquals("UNKNOWN", chat.get(0).getAsJsonObject().get("status").getAsString());
        // The plugin was disabled: Paper's chat event counts again.
        pluginEnabled.set(false);
        listener.onChat(chat("hello", "hello", false));
        assertEquals(1, flush("chat").size());
    }

    @Test
    void capturesConsoleAndRemoteCommandsButNotCommandBlocks() {
        enable();
        listener.serverCommand(proxy(ConsoleCommandSender.class), false, "nexora link ABCD", false);
        listener.serverCommand(proxy(RemoteConsoleCommandSender.class), true, "ban Alex 1", true);
        listener.serverCommand(proxy(BlockCommandSender.class), false, "say hi", false);
        JsonArray commands = flush("commands");
        assertEquals(2, commands.size());
        assertEquals("CONSOLE", commands.get(0).getAsJsonObject().get("executorType").getAsString());
        assertEquals("link [REDACTED]", commands.get(0).getAsJsonObject().get("arguments").getAsString());
        assertEquals("REMOTE", commands.get(1).getAsJsonObject().get("executorType").getAsString());
        assertEquals("DENIED", commands.get(1).getAsJsonObject().get("status").getAsString());
        assertEquals("ban", listener.lastServerCommandName());
    }
}
