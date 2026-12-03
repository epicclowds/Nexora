package dev.mnm.paper.inventory;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.google.gson.JsonArray;
import com.google.gson.JsonParser;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import net.kyori.adventure.text.minimessage.MiniMessage;
import org.junit.jupiter.api.Test;

class ItemTextTest {
    private static JsonArray json(String value) {
        return JsonParser.parseString(value).getAsJsonArray();
    }

    private static final String LEGENDARY = "[{\"text\":\"Legendary \",\"color\":\"#FF5555\",\"bold\":true,\"italic\":false,\"underlined\":false,\"strikethrough\":false,\"obfuscated\":false},"
            + "{\"text\":\"Sword\",\"color\":null,\"bold\":false,\"italic\":true,\"underlined\":true,\"strikethrough\":false,\"obfuscated\":false}]";

    @Test
    void segmentsSurviveTheComponentRoundTrip() {
        Component component = ItemText.toComponent(json(LEGENDARY));
        assertEquals(json(LEGENDARY), ItemText.toSegments(component, true));
    }

    @Test
    void setsEveryDecorationExplicitly() {
        Component component = ItemText.toComponent(json("[{\"text\":\"Plain\",\"color\":null,\"bold\":false,\"italic\":false,\"underlined\":false,\"strikethrough\":false,\"obfuscated\":false}]"));
        assertEquals(TextDecoration.State.FALSE, component.decoration(TextDecoration.ITALIC));
        assertEquals(TextDecoration.State.FALSE, component.decoration(TextDecoration.BOLD));
    }

    @Test
    void reportsMinecraftsItalicDefaultForUnstyledNames() {
        JsonArray segments = ItemText.toSegments(Component.text("Anvil name"), true);
        assertTrue(segments.get(0).getAsJsonObject().get("italic").getAsBoolean());
        JsonArray off = ItemText.toSegments(Component.text("Edited").decoration(TextDecoration.ITALIC, false).color(NamedTextColor.GOLD), true);
        assertEquals(json("[{\"text\":\"Edited\",\"color\":\"#FFAA00\",\"bold\":false,\"italic\":false,\"underlined\":false,\"strikethrough\":false,\"obfuscated\":false}]"), off);
    }

    @Test
    void readsGradientsAndNestedStylesFromOtherPlugins() {
        Component gradient = MiniMessage.miniMessage().deserialize("<!italic><gradient:#FF0000:#0000FF>abc</gradient> <b>x</b>");
        JsonArray segments = ItemText.toSegments(gradient, true);
        assertEquals("#FF0000", segments.get(0).getAsJsonObject().get("color").getAsString());
        assertEquals("#0000FF", segments.get(2).getAsJsonObject().get("color").getAsString());
        assertTrue(segments.get(segments.size() - 1).getAsJsonObject().get("bold").getAsBoolean());
    }

    @Test
    void ignoresEventsAndRejectsMalformedSegments() {
        JsonArray segments = ItemText.toSegments(Component.text("Click").clickEvent(ClickEvent.runCommand("/op x")), false);
        assertEquals(1, segments.size());
        assertThrows(IllegalArgumentException.class, () -> ItemText.toComponent(json("[{\"text\":\"x\",\"color\":\"red\"}]")));
        StringBuilder many = new StringBuilder("[");
        for (int i = 0; i <= ItemText.MAX_SEGMENTS; i++) many.append(i == 0 ? "" : ",").append("{\"text\":\"x\",\"color\":null}");
        assertThrows(IllegalArgumentException.class, () -> ItemText.toComponent(json(many.append("]").toString())));
        assertNull(ItemText.toSegments(Component.text("y".repeat(ItemText.MAX_TEXT + 1)), true));
    }
}
