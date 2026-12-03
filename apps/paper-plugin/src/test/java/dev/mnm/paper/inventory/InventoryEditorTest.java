package dev.mnm.paper.inventory;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import java.lang.reflect.Proxy;
import java.util.HashMap;
import java.util.Map;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.Test;

/**
 * Compare-and-set rules of dashboard edits, independent of the server (empty
 * slots only – real items are covered by /nexora selftest on real servers).
 */
class InventoryEditorTest {
    private final Map<Integer, ItemStack> slots = new HashMap<>();
    private final Inventory inventory = (Inventory) Proxy.newProxyInstance(Inventory.class.getClassLoader(), new Class<?>[] {Inventory.class}, (proxy, method, args) -> switch (method.getName()) {
        case "getItem" -> slots.get((Integer) args[0]);
        case "setItem" -> {
            if (args[1] == null) slots.remove((Integer) args[0]);
            else slots.put((Integer) args[0], (ItemStack) args[1]);
            yield null;
        }
        case "getSize" -> 41;
        default -> throw new UnsupportedOperationException(method.getName());
    });

    private static JsonArray changes(Object... slotBefore) {
        JsonArray list = new JsonArray();
        for (int i = 0; i < slotBefore.length; i += 2) {
            JsonObject change = new JsonObject();
            change.addProperty("slot", (Integer) slotBefore[i]);
            if (slotBefore[i + 1] == null) change.add("before", JsonNull.INSTANCE);
            else change.addProperty("before", (String) slotBefore[i + 1]);
            change.add("after", JsonNull.INSTANCE);
            list.add(change);
        }
        return list;
    }

    @Test
    void appliesWhenEverySlotStillMatches() {
        InventoryEditor.Result result = InventoryEditor.apply(inventory, 41, changes(3, null, 4, null));
        assertEquals("APPLIED", result.status());
        assertEquals(2, result.appliedFps().size());
    }

    @Test
    void rejectsTheWholeRevisionWhenOneSlotChanged() {
        InventoryEditor.Result result = InventoryEditor.apply(inventory, 41, changes(3, null, 4, "a".repeat(64)));
        assertEquals("CONFLICT", result.status());
        assertNull(result.appliedFps());
    }

    @Test
    void rejectsSlotsOutsideTheInventoryAndDuplicates() {
        assertEquals("REJECTED", InventoryEditor.apply(inventory, 41, changes(41, null)).status());
        assertEquals("REJECTED", InventoryEditor.apply(inventory, 27, changes(30, null)).status());
        assertEquals("REJECTED", InventoryEditor.apply(inventory, 41, changes(5, null, 5, null)).status());
    }
}
