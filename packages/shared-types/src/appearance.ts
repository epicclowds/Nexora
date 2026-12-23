/** Dashboard branding, colours, sidebar, login page and widget layout. Appearance only. */

export const BRANDING_ASSETS = ['logo', 'sidebar-logo', 'login-logo', 'favicon', 'login-background'] as const;
export type BrandingAssetKind = (typeof BRANDING_ASSETS)[number];
/** Upload limits in bytes. */
export const BRANDING_ASSET_LIMITS: Record<BrandingAssetKind, number> = {
  logo: 512 * 1024,
  'sidebar-logo': 512 * 1024,
  'login-logo': 512 * 1024,
  favicon: 128 * 1024,
  'login-background': 3 * 1024 * 1024,
};

export const SIDEBAR_WIDTHS = ['NARROW', 'DEFAULT', 'WIDE'] as const;
export const SIDEBAR_ACCENTS = ['BAR', 'FILL', 'SUBTLE'] as const;
export const LOGIN_BACKGROUNDS = ['DEFAULT', 'GRADIENT', 'IMAGE'] as const;

export interface AppearanceColors {
  primary: string | null;
  secondary: string | null;
  link: string | null;
  sidebarAccent: string | null;
  /** Theme-specific accents; they win over `primary`. */
  lightAccent: string | null;
  darkAccent: string | null;
}

export interface AppearanceSettings {
  branding: { appName: string; pageTitle: string; footerText: string };
  colors: AppearanceColors;
  sidebar: {
    width: (typeof SIDEBAR_WIDTHS)[number];
    compact: boolean;
    grouped: boolean;
    collapsedByDefault: boolean;
    showVersion: boolean;
    showLogo: boolean;
    accent: (typeof SIDEBAR_ACCENTS)[number];
  };
  login: {
    welcomeTitle: string;
    description: string;
    background: (typeof LOGIN_BACKGROUNDS)[number];
    gradientFrom: string | null;
    gradientTo: string | null;
    accent: string | null;
  };
}

export const NO_COLORS: AppearanceColors = { primary: null, secondary: null, link: null, sidebarAccent: null, lightAccent: null, darkAccent: null };

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  branding: { appName: '', pageTitle: '', footerText: '' },
  colors: NO_COLORS,
  sidebar: { width: 'DEFAULT', compact: false, grouped: true, collapsedByDefault: false, showVersion: true, showLogo: true, accent: 'BAR' },
  login: { welcomeTitle: '', description: '', background: 'DEFAULT', gradientFrom: null, gradientTo: null, accent: null },
};

/** Colour presets. Light, dark and system themes stay the user's choice. */
export const COLOR_PRESETS = {
  NEXORA: NO_COLORS,
  MINIMAL_LIGHT: { ...NO_COLORS, secondary: '#64748B', lightAccent: '#18181B' },
  MINIMAL_DARK: { ...NO_COLORS, secondary: '#94A3B8', darkAccent: '#E4E4E7' },
} as const satisfies Record<string, AppearanceColors>;
export type ColorPreset = keyof typeof COLOR_PRESETS | 'CUSTOM';

const COLOR_KEYS = Object.keys(NO_COLORS) as (keyof AppearanceColors)[];

export function detectColorPreset(colors: AppearanceColors): ColorPreset {
  for (const [name, preset] of Object.entries(COLOR_PRESETS)) {
    if (COLOR_KEYS.every((k) => (colors[k] ?? null) === (preset as AppearanceColors)[k])) return name as ColorPreset;
  }
  return 'CUSTOM';
}

// ── Colour maths (WCAG 2) ────────────────────────────────────────────

const HEX = /^#[0-9a-fA-F]{6}$/;
/** Approximate surfaces of the two themes (globals.css). */
export const THEME_BACKGROUND = { light: '#FAFAFB', dark: '#0B0C0E' } as const;
export const MIN_ACCENT_CONTRAST = 3;
export const MIN_TEXT_CONTRAST = 4.5;

function channels(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Black or white, whichever is easier to read on `background`. */
export function readableForeground(background: string): string {
  return contrastRatio(background, '#FFFFFF') >= contrastRatio(background, '#0A0A0A') ? '#FFFFFF' : '#0A0A0A';
}

function mix(hex: string, target: string, amount: number): string {
  const [a, b] = [channels(hex), channels(target)];
  return `#${a.map((c, i) => Math.round(c + (b[i] - c) * amount).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

/** The colour itself, or the nearest darker/lighter shade that stays readable in the theme. */
export function accessibleAccent(hex: string, theme: 'light' | 'dark', minimum = MIN_ACCENT_CONTRAST): string {
  const target = theme === 'light' ? '#000000' : '#FFFFFF';
  for (let amount = 0; amount <= 1; amount += 0.05) {
    const shade = amount === 0 ? hex.toUpperCase() : mix(hex, target, amount);
    if (contrastRatio(shade, THEME_BACKGROUND[theme]) >= minimum) return shade;
  }
  return target;
}

/**
 * CSS custom properties for one theme. Only validated #RRGGBB values are
 * emitted, so stored settings can never inject CSS. Status colours (success,
 * warning, error) are never overridden.
 */
export function appearanceVariables(colors: AppearanceColors, theme: 'light' | 'dark'): Record<string, string> {
  const valid = (value: string | null | undefined) => (value && HEX.test(value) ? value : null);
  const vars: Record<string, string> = {};
  const accent = valid(theme === 'light' ? colors.lightAccent : colors.darkAccent) ?? valid(colors.primary);
  if (accent) {
    const shade = accessibleAccent(accent, theme);
    vars['--primary'] = shade;
    vars['--ring'] = shade;
    vars['--primary-foreground'] = readableForeground(shade);
  }
  const secondary = valid(colors.secondary);
  if (secondary) vars['--secondary-accent'] = accessibleAccent(secondary, theme);
  const link = valid(colors.link) ?? accent;
  if (link) vars['--link'] = accessibleAccent(link, theme, MIN_TEXT_CONTRAST);
  const sidebar = valid(colors.sidebarAccent) ?? accent;
  if (sidebar) {
    const shade = accessibleAccent(sidebar, theme);
    vars['--sidebar-accent'] = shade;
    vars['--sidebar-accent-foreground'] = readableForeground(shade);
  }
  return vars;
}

/** `scope`: class of a subtree (login page); default is the whole document. */
export function appearanceCss(colors: AppearanceColors, scope?: string): string {
  const block = (selector: string, theme: 'light' | 'dark') => {
    const entries = Object.entries(appearanceVariables(colors, theme));
    return entries.length ? `${selector}{${entries.map(([k, v]) => `${k}:${v}`).join(';')}}` : '';
  };
  return block(scope ? `.${scope}` : ':root:root', 'light') + block(scope ? `.dark .${scope}` : ':root.dark', 'dark');
}

// ── Dashboard overview widgets ───────────────────────────────────────

export const DASHBOARD_TILES = ['online-players', 'total-players', 'new-players', 'connections', 'player-record', 'active-bans', 'active-mutes', 'anticheat-today'] as const;
export const DASHBOARD_PANELS = ['servers', 'recent-activity', 'recent-punishments', 'anticheat-events', 'network-performance'] as const;
export const DASHBOARD_WIDGETS = [...DASHBOARD_TILES, ...DASHBOARD_PANELS] as const;
export type DashboardWidget = (typeof DASHBOARD_WIDGETS)[number];
export const LAYOUT_DENSITIES = ['SPACIOUS', 'COMPACT'] as const;

export interface DashboardLayout {
  density: (typeof LAYOUT_DENSITIES)[number];
  widgets: { id: DashboardWidget; visible: boolean }[];
}

/** Off until someone enables them, so existing dashboards look the same after an update. */
const HIDDEN_BY_DEFAULT: readonly DashboardWidget[] = ['recent-punishments', 'anticheat-events', 'network-performance'];

export const DEFAULT_DASHBOARD_LAYOUT: DashboardLayout = {
  density: 'SPACIOUS',
  widgets: DASHBOARD_WIDGETS.map((id) => ({ id, visible: !HIDDEN_BY_DEFAULT.includes(id) })),
};

/** Drops unknown and duplicate widgets and appends new ones with their default visibility. */
export function normalizeDashboardLayout(layout: { density?: string; widgets?: readonly { id: string; visible: boolean }[] } | null | undefined): DashboardLayout {
  const known = new Map(DEFAULT_DASHBOARD_LAYOUT.widgets.map((w) => [w.id as string, w]));
  const widgets: DashboardLayout['widgets'] = [];
  for (const w of layout?.widgets ?? []) {
    const match = known.get(w.id);
    if (!match) continue;
    known.delete(w.id);
    widgets.push({ id: match.id, visible: w.visible });
  }
  return { density: layout?.density === 'COMPACT' ? 'COMPACT' : 'SPACIOUS', widgets: [...widgets, ...known.values()].map((w) => ({ ...w })) };
}
