package dev.mnm.plugin.log;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.util.Set;

/**
 * What this server records, sent by the backend with every heartbeat response
 * (Settings → Monitoring). Everything is off until the backend says otherwise.
 */
public record LoggingPolicy(boolean chat, boolean chatCancelled, int chatMaxLength, boolean commands, boolean commandsAllowed, boolean commandsDenied, CommandPrivacy.Rules rules, Set<String> excluded) {
    public static final LoggingPolicy OFF = new LoggingPolicy(false, false, 256, false, false, false, CommandPrivacy.Rules.STRICT, Set.of());

    /** Reads {@code logging} from a heartbeat response; absent (older backend) means off. */
    static LoggingPolicy from(JsonObject heartbeat) {
        if (heartbeat == null || !(heartbeat.get("logging") instanceof JsonObject logging)) return OFF;
        JsonObject chat = object(logging, "chat");
        JsonObject commands = object(logging, "commands");
        int maxLength = chat.has("maxLength") ? Math.clamp(chat.get("maxLength").getAsInt(), 1, 1000) : 256;
        return new LoggingPolicy(flag(chat, "enabled"), flag(chat, "recordCancelled"), maxLength,
                flag(commands, "enabled"), flag(commands, "recordAllowed"), flag(commands, "recordDenied"),
                CommandPrivacy.Rules.from(commands), CommandPrivacy.strings(commands.get("excluded")));
    }

    private static JsonObject object(JsonObject parent, String key) {
        return parent.get(key) instanceof JsonObject o ? o : new JsonObject();
    }

    private static boolean flag(JsonObject o, String key) {
        JsonElement e = o.get(key);
        return e != null && e.isJsonPrimitive() && e.getAsBoolean();
    }
}
