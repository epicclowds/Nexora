package dev.mnm.plugin.cloud;

import com.google.gson.JsonObject;
import java.util.Locale;

/**
 * Group policy reported in every heartbeat response of a server that belongs to
 * a server group. Thread-safe (immutable snapshots behind a volatile field).
 * Without a group everything stays enabled, exactly as before.
 */
public final class InstancePolicy {

    /** EDIT, READ_ONLY, EXTERNAL or DISABLED. */
    public record Snapshot(String group, String inventoryPolicy, boolean statistics) {
        public boolean inventoryEditable() {
            return "EDIT".equals(inventoryPolicy);
        }

        public boolean inventorySnapshots() {
            return !"DISABLED".equals(inventoryPolicy);
        }
    }

    public static final Snapshot NONE = new Snapshot(null, "EDIT", true);

    private volatile Snapshot current = NONE;

    public Snapshot current() {
        return current;
    }

    /** Heartbeat response listener. */
    public void accept(JsonObject heartbeatResponse) {
        if (heartbeatResponse == null || !heartbeatResponse.has("instance") || !heartbeatResponse.get("instance").isJsonObject()) {
            current = NONE;
            return;
        }
        apply(heartbeatResponse.getAsJsonObject("instance"));
    }

    /** Also used for the policy returned at registration. */
    public void apply(JsonObject instance) {
        String group = instance.has("group") ? instance.get("group").getAsString() : null;
        String inventory = instance.has("inventoryPolicy") ? instance.get("inventoryPolicy").getAsString().toUpperCase(Locale.ROOT) : "EDIT";
        if (!java.util.Set.of("EDIT", "READ_ONLY", "EXTERNAL", "DISABLED").contains(inventory)) inventory = "READ_ONLY";
        boolean statistics = !instance.has("statistics") || instance.get("statistics").getAsBoolean();
        current = new Snapshot(group, inventory, statistics);
    }
}
