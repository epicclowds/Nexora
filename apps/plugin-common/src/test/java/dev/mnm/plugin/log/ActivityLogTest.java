package dev.mnm.plugin.log;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import dev.mnm.plugin.BackendException;
import dev.mnm.plugin.log.ActivityLog.ChatStatus;
import dev.mnm.plugin.log.ActivityLog.CommandStatus;
import dev.mnm.plugin.log.ActivityLog.Executor;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;

class ActivityLogTest {
    private static final UUID STEVE = UUID.fromString("069a79f4-44e9-4726-a5be-fca90e38aaf5");
    private static final String ON = """
            {"logging":{"chat":{"enabled":true,"recordCancelled":false,"maxLength":20},
             "commands":{"enabled":true,"recordAllowed":true,"recordDenied":true,"argumentPolicy":"APPROVED_ONLY","full":["ban"],"sensitive":["bank"],"excluded":["help"]}}}""";

    private long now = 1_000_000;
    private final List<JsonObject> sent = new ArrayList<>();
    private RuntimeException failure;

    private ActivityLog log(int capacity) {
        return new ActivityLog(body -> {
            sent.add(body.deepCopy());
            return failure == null ? CompletableFuture.completedFuture(new JsonObject()) : CompletableFuture.failedFuture(failure);
        }, LoggerFactory.getLogger("test"), () -> now, capacity);
    }

    private static ActivityLog enabled(ActivityLog log) {
        log.accept(JsonParser.parseString(ON).getAsJsonObject());
        return log;
    }

    private static void chat(ActivityLog log, String message) {
        log.chat(STEVE, "Steve", message, message, ChatStatus.PROCESSED, null, null, null);
    }

    @Test
    void recordsNothingUntilTheBackendEnablesIt() {
        ActivityLog log = log(10);
        chat(log, "hi");
        log.command(Executor.PLAYER, STEVE, "Steve", "/spawn", CommandStatus.UNKNOWN);
        log.accept(new JsonObject()); // older backend without logging support
        chat(log, "hi");
        assertEquals(0, log.pending());
    }

    @Test
    void redactsBeforeQueueing() {
        ActivityLog log = enabled(log(10));
        log.command(Executor.PLAYER, STEVE, "Steve", "/login hunter2", CommandStatus.UNKNOWN);
        log.command(Executor.PLAYER, STEVE, "Steve", "/ban Alex 1", CommandStatus.HANDLED);
        log.command(Executor.CONSOLE, null, "CONSOLE", "help 2", CommandStatus.UNKNOWN); // excluded
        chat(log, "7login hunter2");
        log.flush();
        String body = sent.getFirst().toString();
        assertFalse(body.contains("hunter2"), body);
        assertEquals("[REDACTED]", sent.getFirst().getAsJsonArray("commands").get(0).getAsJsonObject().get("arguments").getAsString());
        assertEquals("Alex 1", sent.getFirst().getAsJsonArray("commands").get(1).getAsJsonObject().get("arguments").getAsString());
        assertEquals(2, sent.getFirst().getAsJsonArray("commands").size());
    }

    @Test
    void keepsTheOriginalOfModifiedMessagesAndSkipsCancelledOnes() {
        ActivityLog log = enabled(log(10));
        log.chat(STEVE, "Steve", "edited", "raw", ChatStatus.PROCESSED, "trade", "GLOBAL", "MyChat");
        log.chat(STEVE, "Steve", "blocked", "blocked", ChatStatus.CANCELLED, null, null, null);
        chat(log, "x".repeat(50));
        log.flush();
        var chat = sent.getFirst().getAsJsonArray("chat");
        assertEquals(2, chat.size());
        assertEquals("raw", chat.get(0).getAsJsonObject().get("original").getAsString());
        assertEquals(20, chat.get(1).getAsJsonObject().get("message").getAsString().length());
        assertFalse(chat.get(1).getAsJsonObject().has("original"));
    }

    @Test
    void retriesWithBackoffAndTheSameIds() {
        ActivityLog log = enabled(log(10));
        chat(log, "hi");
        failure = new BackendException("down", null);
        log.flush();
        log.flush();
        assertEquals(1, sent.size(), "waits for the backoff");
        assertEquals(1, log.pending());
        now += 1_000;
        failure = null;
        log.flush();
        assertEquals(sent.get(0), sent.get(1), "same event id, so the backend can ignore duplicates");
        assertEquals(0, log.pending());
    }

    @Test
    void discardsBatchesTheBackendRefusesForGood() {
        ActivityLog log = enabled(log(10));
        chat(log, "hi");
        failure = new BackendException(400, "VALIDATION_FAILED", "bad");
        log.flush();
        assertEquals(0, log.pending());
    }

    @Test
    void isBoundedAndReportsPressure() {
        ActivityLog log = enabled(log(3));
        for (int i = 0; i < 5; i++) chat(log, "m" + i);
        assertEquals("{\"pending\":3,\"capacity\":3,\"dropped\":2}", log.queueState().toString());
    }

    @Test
    void splitsLargeBatchesBelowTheBodyLimit() {
        ActivityLog log = log(1_000);
        log.accept(JsonParser.parseString("{\"logging\":{\"chat\":{\"enabled\":true,\"maxLength\":1000}}}").getAsJsonObject());
        for (int i = 0; i < 100; i++) chat(log, "\u20ac".repeat(1000));
        log.drain(System.nanoTime() + TimeUnit.SECONDS.toNanos(10));
        assertEquals(0, log.pending());
        assertTrue(sent.size() > 1);
        for (JsonObject body : sent) assertTrue(body.toString().getBytes(StandardCharsets.UTF_8).length < 100_000);
    }

    @Test
    void dropsUndeliveredEntriesWhenSwitchedOffAndDrainGivesUp() {
        ActivityLog log = enabled(log(10));
        chat(log, "hi");
        failure = new BackendException("down", null);
        log.drain(System.nanoTime() + TimeUnit.SECONDS.toNanos(5)); // returns instead of retrying forever
        assertEquals(1, log.pending());
        log.accept(JsonParser.parseString("{\"logging\":{\"chat\":{\"enabled\":false},\"commands\":{\"enabled\":false}}}").getAsJsonObject());
        assertEquals(0, log.pending());
    }
}
