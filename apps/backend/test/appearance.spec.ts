import { Readable } from 'node:stream';
import { accessibleAccent, appearanceCss, appearanceVariables, COLOR_PRESETS, contrastRatio, DEFAULT_APPEARANCE, DEFAULT_DASHBOARD_LAYOUT, detectColorPreset, NO_COLORS, normalizeDashboardLayout, THEME_BACKGROUND } from '@mnm/shared-types';
import { describe, expect, it } from 'vitest';
import { appearanceSchema, layoutSchema, sniffBrandingType } from '../src/appearance/appearance';
import { readBody } from '../src/appearance/appearance.service';

describe('appearance settings', () => {
  it('has defaults that change nothing', () => {
    expect(appearanceSchema.parse({})).toEqual(DEFAULT_APPEARANCE);
    expect(appearanceCss(NO_COLORS)).toBe('');
    expect(detectColorPreset(NO_COLORS)).toBe('NEXORA');
    expect(detectColorPreset(COLOR_PRESETS.MINIMAL_DARK)).toBe('MINIMAL_DARK');
    expect(detectColorPreset({ ...NO_COLORS, primary: '#6366F1' })).toBe('CUSTOM');
  });

  it('accepts only #RRGGBB colours and plain text', () => {
    expect(appearanceSchema.parse({ colors: { primary: '#6366f1' } }).colors.primary).toBe('#6366F1');
    for (const primary of ['red', '#fff', '#6366F1;}body{display:none', 'url(x)']) expect(appearanceSchema.safeParse({ colors: { primary } }).success, primary).toBe(false);
    expect(appearanceSchema.safeParse({ customCss: 'body{}' }).success).toBe(false);
    expect(appearanceSchema.safeParse({ branding: { appName: 'a\nb' } }).success).toBe(false);
  });

  it('never emits CSS from invalid stored values', () => {
    expect(appearanceCss({ ...NO_COLORS, primary: '#000000}</style><script>' })).toBe('');
  });

  it('keeps accents readable in both themes and leaves status colours alone', () => {
    for (const color of ['#FFFFFF', '#000000', '#FFFF00', '#6366F1']) {
      for (const theme of ['light', 'dark'] as const) expect(contrastRatio(accessibleAccent(color, theme), THEME_BACKGROUND[theme])).toBeGreaterThanOrEqual(3);
    }
    const vars = appearanceVariables({ ...NO_COLORS, primary: '#6366F1', darkAccent: '#22C55E' }, 'dark');
    expect(vars['--primary']).toBe('#22C55E');
    expect(Object.keys(vars).some((k) => /destructive|success|gold|diamond/.test(k))).toBe(false);
  });
});

describe('branding images', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  it('detects the type from the content and refuses SVG and HTML', () => {
    expect(sniffBrandingType('logo', png)).toBe('image/png');
    expect(sniffBrandingType('logo', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="x"/>'))).toBeNull();
    expect(sniffBrandingType('logo', Buffer.from('<!doctype html><script>'))).toBeNull();
    const ico = Buffer.concat([Buffer.from([0, 0, 1, 0, 1, 0]), Buffer.alloc(16)]);
    expect(sniffBrandingType('favicon', ico)).toBe('image/x-icon');
    expect(sniffBrandingType('logo', ico)).toBeNull();
  });

  it('aborts uploads over the limit, with or without a content length', async () => {
    const req = (length?: number) => Object.assign(Readable.from([Buffer.alloc(600), Buffer.alloc(600)]), { headers: length ? { 'content-length': String(length) } : {} }) as never;
    await expect(readBody(req(1200), 1000)).rejects.toMatchObject({ status: 413 });
    await expect(readBody(req(), 1000)).rejects.toMatchObject({ status: 413 });
    expect(await readBody(req(), 2000)).toHaveLength(1200);
  });
});

describe('dashboard layout', () => {
  it('drops unknown widgets and adds new ones with their defaults', () => {
    const layout = normalizeDashboardLayout({ density: 'COMPACT', widgets: [{ id: 'servers', visible: false }, { id: 'gone', visible: true }, { id: 'servers', visible: true }] });
    expect(layout.density).toBe('COMPACT');
    expect(layout.widgets[0]).toEqual({ id: 'servers', visible: false });
    expect(layout.widgets).toHaveLength(DEFAULT_DASHBOARD_LAYOUT.widgets.length);
    expect(normalizeDashboardLayout(null)).toEqual(DEFAULT_DASHBOARD_LAYOUT);
  });

  it('rejects unknown and duplicate widgets on save', () => {
    expect(layoutSchema.safeParse({ widgets: [{ id: 'nope', visible: true }] }).success).toBe(false);
    expect(layoutSchema.safeParse({ widgets: [{ id: 'servers', visible: true }, { id: 'servers', visible: true }] }).success).toBe(false);
  });
});
