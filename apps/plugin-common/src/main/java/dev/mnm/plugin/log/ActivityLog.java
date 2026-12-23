package dev.mnm.plugin.log;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import dev.mnm.plugin.BackendException;
import dev.mnm.plugin.EventQueue;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Function;
import java.util.function.LongSupplier;
import org.slf4j.Logger;

/**
 * Chat and command log: a bounded in-memory queue delivered in batches. The
 * recording methods only check the policy, redact and enqueue, so they are safe
 * and cheap on any thread (tick, region, async chat). Every entry has a unique
 * id, so a batch that is sent again after a lost response is not stored twice.
 */
public final class ActivityLog {
    public enum ChatStatus { PROCESSED, CANCELLED, UNKNOWN }

    public enum Executor { PLAYER, CONSOLE, PLUGIN, REMOTE }

    public enum CommandStatus { UNKNOWN, HANDLED, FAILED, DENIED }

    static final int CAPACITY = 5_000;
    static final int MAX_BATCH = 200;
    /** Below the backend's 100 KB body limit. */
    static final int MAX_BATCH_BYTES = 80_000;
    private static final long MAX_BACKOFF_MS = 60_000;
    private static final long WARN_INTERVAL_MS = 300_000;

    private final EventQueue queue;
    private final Function<JsonObject, CompletableFuture<JsonObject>> sender;
    private final Logger logger;
    private final LongSupplier clock;
    private final AtomicBoolean sending = new AtomicBoolean();
    private volatile LoggingPolicy policy = LoggingPolicy.OFF;
    private volatile long nextAttemptAt;
    private volatile long backoffMs = 1_000;
    private volatile long lastDropWarning;

    public ActivityLog(Function<JsonObject, CompletableFuture<JsonObject>> sender, Logger logger) {
        this(sender, logger, System::currentTimeMillis, CAPACITY);
    }

    ActivityLog(Function<JsonObject, CompletableFuture<JsonObject>> sender, Logger logger, LongSupplier clock, int capacity) {
        this.sender = sender;
        this.logger = logger;
        this.clock = clock;
        this.queue = new EventQueue(capacity);
    }

    public LoggingPolicy policy() {
        return policy;
    }

    /** Heartbeat response listener: setting changes apply without a restart. */
    public void accept(JsonObject heartbeat) {
        LoggingPolicy next = LoggingPolicy.from(heartbeat);
        LoggingPolicy previous = policy;
        policy = next;
        if (previous.chat() != next.chat() || previous.commands() != next.commands()) {
            logger.info("Activity logging: chat {}, commands {} (Dashboard -> Settings -> Monitoring)", next.chat() ? "on" : "off", next.commands() ? "on" : "off");
        }
        // Switched off: what was not delivered yet is discarded.
        if (!next.chat() && !next.commands()) queue.acknowledge(queue.peek(Integer.MAX_VALUE));
    }

    /** {@code original} is the submitted text; {@code message} what is left after other plugins processed it. */
    public void chat(UUID player, String username, String message, String original, ChatStatus status, String channel, String scope, String integration) {
        LoggingPolicy p = policy;
        if (!p.chat() || (status == ChatStatus.CANCELLED && !p.chatCancelled())) return;
        String text = limit(message, p);
        String submitted = original == null ? null : limit(original, p);
        JsonObject entry = entry("chat");
        entry.addProperty("uuid", player.toString());
        entry.addProperty("username", username);
        entry.addProperty("message", text);
        if (submitted != null && !submitted.equals(text)) entry.addProperty("original", submitted);
        entry.addProperty("status", status.name());
        if (channel != null) entry.addProperty("channel", channel);
        if (scope != null) entry.addProperty("scope", scope);
        if (integration != null) entry.addProperty("integration", integration);
        queue.add(entry);
    }

    /** {@code line} is redacted before anything else happens with it. */
    public void command(Executor type, UUID player, String executor, String line, CommandStatus status) {
        LoggingPolicy p = policy;
        if (!p.commands() || !(status == CommandStatus.DENIED ? p.commandsDenied() : p.commandsAllowed())) return;
        CommandPrivacy.Redacted safe = CommandPrivacy.redact(line, p.rules());
        if (safe.name().isEmpty() || CommandPrivacy.contains(p.excluded(), safe.name())) return;
        JsonObject entry = entry("commands");
        if (player != null) entry.addProperty("uuid", player.toString());
        if (executor != null) entry.addProperty("executor", executor);
        entry.addProperty("executorType", type.name());
        entry.addProperty("command", safe.name());
        if (safe.arguments() != null) entry.addProperty("arguments", safe.arguments());
        entry.addProperty("status", status.name());
        queue.add(entry);
    }

    private static String limit(String message, LoggingPolicy p) {
        String text = CommandPrivacy.redactChat(message);
        return text.length() > p.chatMaxLength() ? text.substring(0, p.chatMaxLength()) : text;
    }

    private JsonObject entry(String kind) {
        JsonObject o = new JsonObject();
        o.addProperty("kind", kind);
        o.addProperty("id", UUID.randomUUID().toString());
        o.addProperty("at", clock.getAsLong());
        return o;
    }

    /** Queue pressure for the heartbeat body. */
    public JsonObject queueState() {
        JsonObject o = new JsonObject();
        o.addProperty("pending", queue.size());
        o.addProperty("capacity", queue.capacity());
        o.addProperty("dropped", queue.droppedTotal());
        return o;
    }

    public int pending() {
        return queue.size();
    }

    /** Sends the next batch unless one is under way or the last attempt just failed. Never blocks. */
    public void flush() {
        warnAboutDrops();
        if (queue.size() == 0 || clock.getAsLong() < nextAttemptAt || !sending.compareAndSet(false, true)) return;
        List<JsonObject> batch = nextBatch();
        send(batch).whenComplete((ok, error) -> {
            if (error == null) {
                queue.acknowledge(batch);
                backoffMs = 1_000;
                nextAttemptAt = 0;
            } else {
                onFailure(batch, error);
            }
            sending.set(false);
        });
    }

    /** Shutdown: delivers what is left, at most until {@code deadlineNanos} (System.nanoTime). */
    public void drain(long deadlineNanos) {
        try {
            while (queue.size() > 0) {
                long remaining = deadlineNanos - System.nanoTime();
                if (remaining <= 0) break;
                List<JsonObject> batch = nextBatch();
                send(batch).get(remaining, TimeUnit.NANOSECONDS);
                queue.acknowledge(batch);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (Exception e) {
            logger.warn("{} chat/command log entries could not be delivered before the shutdown", queue.size());
        }
    }

    private CompletableFuture<JsonObject> send(List<JsonObject> batch) {
        JsonArray chat = new JsonArray();
        JsonArray commands = new JsonArray();
        for (JsonObject entry : batch) ("chat".equals(entry.get("kind").getAsString()) ? chat : commands).add(entry);
        JsonObject body = new JsonObject();
        body.add("chat", chat);
        body.add("commands", commands);
        try {
            return sender.apply(body);
        } catch (RuntimeException e) {
            return CompletableFuture.failedFuture(e);
        }
    }

    private List<JsonObject> nextBatch() {
        List<JsonObject> batch = queue.peek(MAX_BATCH);
        int bytes = 0;
        for (int i = 0; i < batch.size(); i++) {
            bytes += batch.get(i).toString().getBytes(StandardCharsets.UTF_8).length + 1;
            if (bytes > MAX_BATCH_BYTES && i > 0) return List.copyOf(batch.subList(0, i));
        }
        return batch;
    }

    private void onFailure(List<JsonObject> batch, Throwable error) {
        Throwable cause = error;
        while (cause.getCause() != null && !(cause instanceof BackendException)) cause = cause.getCause();
        if (cause instanceof BackendException e && (e.status() == 400 || e.status() == 404 || e.status() == 413)) {
            // Sending the same batch again cannot succeed.
            queue.acknowledge(batch);
            logger.warn("The backend refused {} chat/command log entries ({})", batch.size(), e.code());
            return;
        }
        nextAttemptAt = clock.getAsLong() + backoffMs;
        backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
    }

    private void warnAboutDrops() {
        long now = clock.getAsLong();
        if (now - lastDropWarning < WARN_INTERVAL_MS || !queue.consumeOverflow()) return;
        lastDropWarning = now;
        logger.warn("The chat/command log queue is full ({} entries): the oldest entries are dropped ({} so far)", queue.capacity(), queue.droppedTotal());
    }
}
