package dev.mnm.plugin.log;

import static org.junit.jupiter.api.Assertions.assertEquals;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import org.junit.jupiter.api.Test;

/** Runs the vectors shared with the TypeScript implementation (packages/shared-types/test-vectors). */
class CommandPrivacyTest {
    private static JsonObject vectors() throws Exception {
        try (var reader = new InputStreamReader(CommandPrivacyTest.class.getResourceAsStream("/vectors/command-privacy.json"), StandardCharsets.UTF_8)) {
            return JsonParser.parseReader(reader).getAsJsonObject();
        }
    }

    private static CommandPrivacy.Rules rules(JsonObject vectors) {
        JsonObject r = vectors.getAsJsonObject("rules");
        return new CommandPrivacy.Rules("APPROVED_ONLY".equals(r.get("argumentPolicy").getAsString()), CommandPrivacy.strings(r.get("fullArgumentCommands")), CommandPrivacy.strings(r.get("sensitiveCommands")));
    }

    @Test
    void matchesTheSharedCommandVectors() throws Exception {
        JsonObject vectors = vectors();
        for (JsonElement element : vectors.getAsJsonArray("commands")) {
            JsonObject v = element.getAsJsonObject();
            String line = v.get("line").getAsString();
            CommandPrivacy.Redacted result = CommandPrivacy.redact(line, rules(vectors));
            assertEquals(v.get("name").getAsString(), result.name(), line);
            assertEquals(v.get("arguments").isJsonNull() ? null : v.get("arguments").getAsString(), result.arguments(), line);
        }
    }

    @Test
    void matchesTheSharedChatVectors() throws Exception {
        for (JsonElement element : vectors().getAsJsonArray("chat")) {
            JsonObject v = element.getAsJsonObject();
            assertEquals(v.get("expected").getAsString(), CommandPrivacy.redactChat(v.get("message").getAsString()));
        }
    }

    @Test
    void approvedListCannotWeakenBuiltInRules() {
        CommandPrivacy.Rules rules = new CommandPrivacy.Rules(true, Set.of("login", "msg", "nexora"), Set.of());
        assertEquals("[REDACTED]", CommandPrivacy.redact("/login hunter2", rules).arguments());
        assertEquals("[REDACTED]", CommandPrivacy.redact("/msg Steve hi", rules).arguments());
        assertEquals("link [REDACTED]", CommandPrivacy.redact("/nexora link CODE", rules).arguments());
        assertEquals("[REDACTED]", CommandPrivacy.redact("/ban Steve 1", CommandPrivacy.Rules.STRICT).arguments());
        // A non-breaking space also separates the name from its arguments.
        assertEquals("login", CommandPrivacy.redact("/login\u00a0hunter2", rules).name());
    }
}
