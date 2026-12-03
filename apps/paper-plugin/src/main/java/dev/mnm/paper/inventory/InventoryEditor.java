package dev.mnm.paper.inventory;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.List;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;

/**
 * Applies one dashboard revision to an inventory: every slot must still hold
 * the expected item (fingerprint), otherwise nothing changes. Must run on the
 * thread that owns the inventory (the player's entity thread, or the region of
 * a block), so validation and application happen without any change in between.
 */
public final class InventoryEditor {
    private InventoryEditor() {}

    /** APPLIED (with fingerprints of the applied slots), CONFLICT or REJECTED. */
    public record Result(String status, String message, JsonObject appliedFps) {}

    public static Result apply(Inventory inventory, int size, JsonArray changes) {
        List<Integer> slots = new ArrayList<>();
        List<ItemStack> targets = new ArrayList<>();
        for (JsonElement element : changes) {
            JsonObject change = element.getAsJsonObject();
            int slot = change.get("slot").getAsInt();
            if (slot < 0 || slot >= size) return new Result("REJECTED", "Slot " + slot + " does not exist", null);
            if (slots.contains(slot)) return new Result("REJECTED", "Slot " + slot + " is changed twice", null);
            String expected = change.get("before").isJsonNull() ? null : change.get("before").getAsString();
            String actual = ItemCodec.fingerprint(inventory.getItem(slot));
            if (expected == null ? actual != null : !expected.equals(actual)) {
                return new Result("CONFLICT", "Slot " + slot + " changed in game since the edit was made", null);
            }
            try {
                targets.add(change.get("after").isJsonNull() ? null : ItemCodec.decode(change.getAsJsonObject("after")));
            } catch (RuntimeException | LinkageError e) {
                return new Result("REJECTED", "Slot " + slot + ": " + e.getMessage(), null);
            }
            slots.add(slot);
        }
        JsonObject applied = new JsonObject();
        for (int i = 0; i < slots.size(); i++) {
            inventory.setItem(slots.get(i), targets.get(i));
            applied.addProperty(String.valueOf(slots.get(i)), ItemCodec.fingerprint(inventory.getItem(slots.get(i))));
        }
        return new Result("APPLIED", null, applied);
    }

    /**
     * Runtime self-test on a real container (e.g. a chest placed by the
     * self-test command), on the thread owning it: encodes, applies a revision,
     * verifies compare-and-set rejects a stale one, and restores the slot.
     *
     * @return problems found (empty = passed)
     */
    public static List<String> selfCheck(Inventory inventory) {
        List<String> problems = new ArrayList<>();
        ItemStack original = inventory.getItem(0);
        inventory.setItem(0, ItemStack.of(org.bukkit.Material.DIAMOND, 3));
        String before = ItemCodec.fingerprint(inventory.getItem(0));
        JsonObject after = ItemCodec.encode(0, inventory.getItem(0));
        after.addProperty("amount", 5);
        after.addProperty("name", "Nexora self-test");
        JsonArray changes = new JsonArray();
        JsonObject change = new JsonObject();
        change.addProperty("slot", 0);
        change.addProperty("before", before);
        change.add("after", after);
        changes.add(change);
        Result applied = apply(inventory, inventory.getSize(), changes);
        ItemStack now = inventory.getItem(0);
        if (!"APPLIED".equals(applied.status()) || now == null || now.getAmount() != 5) problems.add("inventory edit was not applied (" + applied.status() + ", " + applied.message() + ")");
        // The same revision again: slot 0 no longer matches "before" → conflict, nothing changes.
        Result stale = apply(inventory, inventory.getSize(), changes);
        ItemStack unchanged = inventory.getItem(0);
        if (!"CONFLICT".equals(stale.status()) || unchanged == null || unchanged.getAmount() != 5) problems.add("a stale inventory edit was not rejected as a conflict (" + stale.status() + ")");
        JsonObject snapshot = ItemCodec.container(inventory, inventory.getSize());
        if (!snapshot.has("fp") || snapshot.getAsJsonArray("items").isEmpty()) problems.add("inventory snapshot is empty");
        inventory.setItem(0, original);
        problems.addAll(formattingCheck(inventory));
        return problems;
    }

    private static final String FORMATTED_NAME = "[{\"text\":\"Le\",\"color\":\"#FF5555\",\"bold\":true,\"italic\":false,\"underlined\":false,\"strikethrough\":false,\"obfuscated\":false},"
            + "{\"text\":\"gend\",\"color\":\"#7F55AA\",\"bold\":true,\"italic\":false,\"underlined\":false,\"strikethrough\":false,\"obfuscated\":false},"
            + "{\"text\":\" Sword\",\"color\":null,\"bold\":false,\"italic\":true,\"underlined\":true,\"strikethrough\":false,\"obfuscated\":false}]";
    private static final String FORMATTED_LORE = "[[{\"text\":\"Forged in \",\"color\":\"#AAAAAA\",\"bold\":false,\"italic\":false,\"underlined\":false,\"strikethrough\":false,\"obfuscated\":false},"
            + "{\"text\":\"fire\",\"color\":\"#FFAA00\",\"bold\":false,\"italic\":false,\"underlined\":false,\"strikethrough\":true,\"obfuscated\":false}],[]]";

    /**
     * A formatted name and lore (HEX colours, legacy palette colours, bold,
     * italic, underline, strikethrough) applied through the edit path, read
     * back from the real item meta, and again after a serialisation round trip
     * (how the server stores the item while the player is offline).
     */
    private static List<String> formattingCheck(Inventory inventory) {
        List<String> problems = new ArrayList<>();
        ItemStack original = inventory.getItem(1);
        inventory.setItem(1, null);
        JsonObject after = new JsonObject();
        after.addProperty("id", "minecraft:diamond_sword");
        after.addProperty("amount", 1);
        after.addProperty("name", "Legend Sword");
        after.add("nameSegments", com.google.gson.JsonParser.parseString(FORMATTED_NAME));
        after.add("loreSegments", com.google.gson.JsonParser.parseString(FORMATTED_LORE));
        JsonArray changes = new JsonArray();
        JsonObject change = new JsonObject();
        change.addProperty("slot", 1);
        change.add("before", com.google.gson.JsonNull.INSTANCE);
        change.add("after", after);
        changes.add(change);
        Result result = apply(inventory, inventory.getSize(), changes);
        ItemStack item = inventory.getItem(1);
        if (!"APPLIED".equals(result.status()) || item == null) {
            problems.add("formatted item was not applied (" + result.status() + ", " + result.message() + ")");
        } else {
            JsonObject read = ItemCodec.encode(1, item);
            JsonObject reloaded = ItemCodec.encode(1, ItemStack.deserializeBytes(item.serializeAsBytes()));
            for (JsonObject json : List.of(read, reloaded)) {
                String phase = json == read ? "" : " after reloading";
                if (!com.google.gson.JsonParser.parseString(FORMATTED_NAME).equals(json.get("nameSegments"))) problems.add("formatted name differs" + phase + ": " + json.get("nameSegments"));
                if (!com.google.gson.JsonParser.parseString(FORMATTED_LORE).equals(json.get("loreSegments"))) problems.add("formatted lore differs" + phase + ": " + json.get("loreSegments"));
                if (!"Legend Sword".equals(json.has("name") ? json.get("name").getAsString() : null)) problems.add("plain name differs" + phase);
            }
        }
        inventory.setItem(1, original);
        return problems;
    }
}
