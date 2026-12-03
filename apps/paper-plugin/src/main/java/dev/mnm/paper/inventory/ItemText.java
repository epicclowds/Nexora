package dev.mnm.paper.inventory;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.TextComponent;
import net.kyori.adventure.text.format.TextColor;
import net.kyori.adventure.text.format.TextDecoration;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;

/**
 * Formatted item names and lore as styled segments ({@code text, color,
 * bold, italic, underlined, strikethrough, obfuscated}) – the form the
 * dashboard parses its formatting syntax into (shared-types item-text).
 *
 * <p>Segments become Adventure components with every decoration set
 * explicitly, so the item looks exactly like the dashboard preview. The
 * plugin never parses formatting strings itself: nothing in a segment can
 * add click or hover events, fonts or other components.
 */
final class ItemText {
    static final int MAX_TEXT = 512;
    static final int MAX_SEGMENTS = 256;
    private static final Pattern HEX = Pattern.compile("^#[0-9A-F]{6}$");
    private static final PlainTextComponentSerializer PLAIN = PlainTextComponentSerializer.plainText();
    private static final Map<String, TextDecoration> DECORATIONS = Map.of(
            "bold", TextDecoration.BOLD,
            "italic", TextDecoration.ITALIC,
            "underlined", TextDecoration.UNDERLINED,
            "strikethrough", TextDecoration.STRIKETHROUGH,
            "obfuscated", TextDecoration.OBFUSCATED);

    private ItemText() {}

    /**
     * Component for one name or lore line.
     *
     * @throws IllegalArgumentException for malformed segments
     */
    static Component toComponent(JsonArray segments) {
        if (segments.size() > MAX_SEGMENTS) throw new IllegalArgumentException("Too many formatted segments");
        List<Component> parts = new ArrayList<>();
        int length = 0;
        for (JsonElement element : segments) {
            JsonObject s = element.getAsJsonObject();
            String text = s.get("text").getAsString();
            length += text.length();
            if (length > MAX_TEXT * 4) throw new IllegalArgumentException("Formatted text is too long");
            // Immutable Component methods only (no builders): their signatures are the same in the
            // Adventure versions of every supported Paper release (26.1.2 lacks some builder overloads).
            Component part = Component.text(text);
            JsonElement color = s.get("color");
            if (color != null && !color.isJsonNull()) {
                String hex = color.getAsString();
                if (!HEX.matcher(hex).matches()) throw new IllegalArgumentException("Invalid colour " + hex);
                part = part.color(TextColor.fromHexString(hex));
            }
            for (Map.Entry<String, TextDecoration> d : DECORATIONS.entrySet()) {
                JsonElement value = s.get(d.getKey());
                part = part.decoration(d.getValue(), value != null && !value.isJsonNull() && value.getAsBoolean());
            }
            parts.add(part);
        }
        // Root: not italic, so lines without segments do not fall back to Minecraft's italic default.
        if (parts.size() == 1) return parts.getFirst();
        return Component.text("").decoration(TextDecoration.ITALIC, false).children(parts);
    }

    /**
     * Segments of an item's name or lore line as it appears in game, or null
     * when it cannot be represented completely (then only the plain text is
     * reported and the dashboard edits it as plain text).
     *
     * @param italicByDefault Minecraft renders custom names and lore italic unless switched off
     */
    static JsonArray toSegments(Component component, boolean italicByDefault) {
        List<JsonObject> out = new ArrayList<>();
        Style root = new Style(null, false, italicByDefault, false, false, false);
        if (!walk(component, root, out)) return null;
        JsonArray array = new JsonArray();
        out.forEach(array::add);
        return array.size() > MAX_SEGMENTS ? null : array;
    }

    private record Style(String color, boolean bold, boolean italic, boolean underlined, boolean strikethrough, boolean obfuscated) {
        Style apply(net.kyori.adventure.text.format.Style s) {
            return new Style(
                    s.color() != null ? s.color().asHexString().toUpperCase(java.util.Locale.ROOT) : color,
                    state(s, TextDecoration.BOLD, bold),
                    state(s, TextDecoration.ITALIC, italic),
                    state(s, TextDecoration.UNDERLINED, underlined),
                    state(s, TextDecoration.STRIKETHROUGH, strikethrough),
                    state(s, TextDecoration.OBFUSCATED, obfuscated));
        }

        private static boolean state(net.kyori.adventure.text.format.Style s, TextDecoration d, boolean inherited) {
            return switch (s.decoration(d)) {
                case TRUE -> true;
                case FALSE -> false;
                case NOT_SET -> inherited;
            };
        }
    }

    private static boolean walk(Component component, Style inherited, List<JsonObject> out) {
        Style style = inherited.apply(component.style());
        String text = component instanceof TextComponent tc ? tc.content() : PLAIN.serialize(component.children(List.of()));
        if (!text.isEmpty()) {
            JsonObject last = out.isEmpty() ? null : out.getLast();
            if (last != null && sameStyle(last, style)) {
                last.addProperty("text", last.get("text").getAsString() + text);
            } else {
                if (out.size() >= MAX_SEGMENTS) return false;
                JsonObject segment = new JsonObject();
                segment.addProperty("text", text);
                if (style.color() == null) segment.add("color", com.google.gson.JsonNull.INSTANCE);
                else segment.addProperty("color", style.color());
                segment.addProperty("bold", style.bold());
                segment.addProperty("italic", style.italic());
                segment.addProperty("underlined", style.underlined());
                segment.addProperty("strikethrough", style.strikethrough());
                segment.addProperty("obfuscated", style.obfuscated());
                out.add(segment);
            }
            if (out.getLast().get("text").getAsString().length() > MAX_TEXT) return false;
        }
        for (Component child : component.children()) {
            if (!walk(child, style, out)) return false;
        }
        return true;
    }

    private static boolean sameStyle(JsonObject segment, Style style) {
        JsonElement color = segment.get("color");
        String c = color.isJsonNull() ? null : color.getAsString();
        return java.util.Objects.equals(c, style.color())
                && segment.get("bold").getAsBoolean() == style.bold()
                && segment.get("italic").getAsBoolean() == style.italic()
                && segment.get("underlined").getAsBoolean() == style.underlined()
                && segment.get("strikethrough").getAsBoolean() == style.strikethrough()
                && segment.get("obfuscated").getAsBoolean() == style.obfuscated();
    }
}
