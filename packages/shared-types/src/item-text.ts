/**
 * Formatted item names and lore for the inventory editor.
 *
 * One syntax is used everywhere (documented in docs/architecture/inventory.md):
 *
 * - Legacy codes with `&`: colours `&0`–`&f`, styles `&l` bold, `&o` italic,
 *   `&n` underlined, `&m` strikethrough, `&k` obfuscated, `&r` reset.
 *   A colour code resets the styles (as in Minecraft), so styles follow it:
 *   `&#FF5555&lLegendary Sword`.
 * - HEX colours: `&#RRGGBB`, `<#RRGGBB>…</#RRGGBB>`, `<color:#RRGGBB>`.
 * - MiniMessage colour and style tags: `<red>`, `<bold>`, `<!italic>`, `<reset>`, …
 * - Gradients: `<gradient:#FF0000:#0000FF>Text</gradient>`, `<rainbow>Text</rainbow>`.
 * - `\&`, `\<`, `\{` and `\\` produce the literal character (e.g. `R\&D`).
 *
 * A bare `#RRGGBB` is plain text: it is ambiguous (`#1 Sword`, `#FFFFFF Paint`).
 *
 * The text is parsed into {@link ItemTextSegment}s once – in the backend – and
 * the Paper plugin builds the item's Adventure components from exactly those
 * segments, so the dashboard preview (which renders the same segments) shows
 * what the game shows. Gradients become per-character colours.
 */
import { HEX_COLOR, LEGACY_COLORS, NAMED_COLORS, parseMinecraftText, type TextSegment } from './minecraft-text';

/** Longest name or lore line accepted from the editor (characters of formatted text). */
export const ITEM_TEXT_MAX_LENGTH = 512;
/** Most lore lines per item. */
export const ITEM_LORE_MAX_LINES = 20;
/** Most segments per line (a 100-character gradient needs 100). */
export const ITEM_TEXT_MAX_SEGMENTS = 256;

export type ItemTextSegment = TextSegment;

/** Default colours Minecraft uses when a segment has no colour of its own. */
export const ITEM_DEFAULT_COLORS = { name: '#FFFFFF', lore: '#AA00AA' } as const;

/** Parses editor text into segments (whitespace kept, gradients per character). */
export function parseItemText(input: string | null | undefined): ItemTextSegment[] {
  const segments = parseMinecraftText(input, { maxLength: ITEM_TEXT_MAX_LENGTH, gradients: true, escapes: true, preserveWhitespace: true });
  return segments.slice(0, ITEM_TEXT_MAX_SEGMENTS);
}

export function itemPlainText(segments: readonly ItemTextSegment[]): string {
  return segments.map((s) => s.text).join('');
}

export type ItemTextProblem = 'INVALID_HEX' | 'INVALID_COLOR' | 'TOO_LONG' | 'TOO_COMPLEX';

/**
 * Mistakes in editor text that would otherwise silently show up as plain text
 * in the game: malformed HEX colours, unknown colour arguments, overlong text.
 */
export function itemTextProblems(input: string | null | undefined): ItemTextProblem[] {
  if (!input) return [];
  const problems = new Set<ItemTextProblem>();
  if (input.length > ITEM_TEXT_MAX_LENGTH) problems.add('TOO_LONG');
  const text = input.replace(/\\[&<{§\\]/g, '');
  // &# not followed by six hex digits.
  for (const m of text.matchAll(/&#([0-9A-Za-z]{0,6})/g)) if (!/^[0-9A-Fa-f]{6}$/.test(m[1])) problems.add('INVALID_HEX');
  // <#…> and </#…> tags.
  for (const m of text.matchAll(/<\/?#([^>]*)>/g)) if (!/^[0-9A-Fa-f]{6}$/.test(m[1])) problems.add('INVALID_HEX');
  // {#…}
  for (const m of text.matchAll(/\{#([^}]*)\}/g)) if (!/^[0-9A-Fa-f]{6}$/.test(m[1])) problems.add('INVALID_HEX');
  // <color:…>, <c:…>, <gradient:…:…>
  for (const m of text.matchAll(/<(color|colour|c|gradient|transition):([^>]*)>/gi)) {
    const args = m[2].split(':');
    for (const arg of args) {
      const v = arg.trim().toLowerCase();
      if (!v) continue;
      if (v.startsWith('#')) {
        if (!HEX_COLOR.test(v)) problems.add('INVALID_HEX');
      } else if (!NAMED_COLORS[v] && !/^-?\d+(\.\d+)?$/.test(v)) {
        // Numbers are gradient phases.
        problems.add('INVALID_COLOR');
      }
    }
  }
  if (parseMinecraftText(input, { maxLength: ITEM_TEXT_MAX_LENGTH, gradients: true, escapes: true, preserveWhitespace: true }).length > ITEM_TEXT_MAX_SEGMENTS) problems.add('TOO_COMPLEX');
  return [...problems];
}

const LEGACY_BY_COLOR: Record<string, string> = Object.fromEntries(Object.entries(LEGACY_COLORS).map(([code, color]) => [color, code]));

/**
 * Editor text for segments reported by the plugin (the inverse of
 * {@link parseItemText}: parsing the result yields the same segments).
 * Palette colours use their legacy code, other colours `&#RRGGBB`.
 */
export function itemTextFromSegments(segments: readonly ItemTextSegment[]): string {
  let out = '';
  let previous: ItemTextSegment | null = null;
  for (const s of segments) {
    if (!s.text) continue;
    const plainPrevious = previous ?? { color: null, bold: false, italic: false, underlined: false, strikethrough: false, obfuscated: false };
    const sameStyle =
      plainPrevious.color === s.color &&
      plainPrevious.bold === s.bold &&
      plainPrevious.italic === s.italic &&
      plainPrevious.underlined === s.underlined &&
      plainPrevious.strikethrough === s.strikethrough &&
      plainPrevious.obfuscated === s.obfuscated;
    if (!sameStyle) {
      // Only adding styles to the same colour needs no colour code; anything else restarts the style.
      const onlyAdds =
        plainPrevious.color === s.color &&
        (!plainPrevious.bold || s.bold) &&
        (!plainPrevious.italic || s.italic) &&
        (!plainPrevious.underlined || s.underlined) &&
        (!plainPrevious.strikethrough || s.strikethrough) &&
        (!plainPrevious.obfuscated || s.obfuscated);
      if (!onlyAdds) out += s.color ? (LEGACY_BY_COLOR[s.color] ? `&${LEGACY_BY_COLOR[s.color]}` : `&${s.color}`) : '&r';
      const base = onlyAdds ? plainPrevious : { bold: false, italic: false, underlined: false, strikethrough: false, obfuscated: false };
      if (s.bold && !base.bold) out += '&l';
      if (s.italic && !base.italic) out += '&o';
      if (s.underlined && !base.underlined) out += '&n';
      if (s.strikethrough && !base.strikethrough) out += '&m';
      if (s.obfuscated && !base.obfuscated) out += '&k';
    }
    out += escapeItemText(s.text);
    previous = s;
  }
  return out;
}

/** Escapes characters that would otherwise start a code or tag. */
export function escapeItemText(text: string): string {
  return text
    .replace(/\\(?=[&<{§\\])/g, '\\\\')
    .replace(/&(?=[0-9a-fk-orA-FK-ORxX#])/g, '\\&')
    .replace(/§/g, '\\§')
    .replace(/<(?=[#!/a-zA-Z])/g, '\\<')
    .replace(/\{(?=#)/g, '\\{');
}
