package dev.mnm.paper.api;

import java.util.Objects;
import java.util.UUID;

/** One chat message reported through {@link ChatLogApi}. */
public final class ChatLogEntry {
    /** PROCESSED: the plugin sent it on; CANCELLED: it was blocked; UNKNOWN: the plugin cannot tell. */
    public enum Status { PROCESSED, CANCELLED, UNKNOWN }

    public enum Scope { GLOBAL, LOCAL }

    private final UUID player;
    private final String username;
    private final String message;
    private final String originalMessage;
    private final Status status;
    private final String channel;
    private final Scope scope;

    private ChatLogEntry(Builder b) {
        this.player = b.player;
        this.username = b.username;
        this.message = b.message;
        this.originalMessage = b.originalMessage;
        this.status = b.status;
        this.channel = b.channel;
        this.scope = b.scope;
    }

    /** @param message the final text, without formatting codes */
    public static Builder builder(UUID player, String username, String message) {
        return new Builder(player, username, message);
    }

    public UUID player() {
        return player;
    }

    public String username() {
        return username;
    }

    public String message() {
        return message;
    }

    /** The submitted text when it differs from {@link #message()}, otherwise null. */
    public String originalMessage() {
        return originalMessage;
    }

    public Status status() {
        return status;
    }

    public String channel() {
        return channel;
    }

    public Scope scope() {
        return scope;
    }

    public static final class Builder {
        private final UUID player;
        private final String username;
        private final String message;
        private String originalMessage;
        private Status status = Status.UNKNOWN;
        private String channel;
        private Scope scope;

        private Builder(UUID player, String username, String message) {
            this.player = Objects.requireNonNull(player, "player");
            this.username = Objects.requireNonNull(username, "username");
            this.message = Objects.requireNonNull(message, "message");
        }

        public Builder originalMessage(String originalMessage) {
            this.originalMessage = originalMessage;
            return this;
        }

        public Builder status(Status status) {
            this.status = Objects.requireNonNull(status, "status");
            return this;
        }

        public Builder channel(String channel) {
            this.channel = channel;
            return this;
        }

        public Builder scope(Scope scope) {
            this.scope = scope;
            return this;
        }

        public ChatLogEntry build() {
            return new ChatLogEntry(this);
        }
    }
}
