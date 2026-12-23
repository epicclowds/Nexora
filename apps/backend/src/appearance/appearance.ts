import { BRANDING_ASSETS, DASHBOARD_WIDGETS, HEX_COLOR, LAYOUT_DENSITIES, LOGIN_BACKGROUNDS, SIDEBAR_ACCENTS, SIDEBAR_WIDTHS } from '@mnm/shared-types';
import { z } from 'zod';
import { sniffIconType } from '../luckperms/rank-display';

/** Only #RRGGBB: the values end up in a style element. */
const color = z
  .string()
  .regex(HEX_COLOR, 'Must be a #RRGGBB colour')
  .transform((v) => v.toUpperCase())
  .nullable()
  .default(null);
/** Plain text, one line, no control characters. */
const line = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    // eslint-disable-next-line no-control-regex
    .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'Control characters are not allowed')
    .default('');

export const appearanceSchema = z
  .object({
    branding: z.object({ appName: line(48), pageTitle: line(80), footerText: line(200) }).strict().prefault({}),
    colors: z.object({ primary: color, secondary: color, link: color, sidebarAccent: color, lightAccent: color, darkAccent: color }).strict().prefault({}),
    sidebar: z
      .object({
        width: z.enum(SIDEBAR_WIDTHS).default('DEFAULT'),
        compact: z.boolean().default(false),
        grouped: z.boolean().default(true),
        collapsedByDefault: z.boolean().default(false),
        showVersion: z.boolean().default(true),
        showLogo: z.boolean().default(true),
        accent: z.enum(SIDEBAR_ACCENTS).default('BAR'),
      })
      .strict()
      .prefault({}),
    login: z
      .object({
        welcomeTitle: line(80),
        description: line(300),
        background: z.enum(LOGIN_BACKGROUNDS).default('DEFAULT'),
        gradientFrom: color,
        gradientTo: color,
        accent: color,
      })
      .strict()
      .prefault({}),
  })
  .strict();

export const layoutSchema = z
  .object({
    density: z.enum(LAYOUT_DENSITIES).default('SPACIOUS'),
    widgets: z
      .array(z.object({ id: z.enum(DASHBOARD_WIDGETS), visible: z.boolean() }).strict())
      .max(DASHBOARD_WIDGETS.length)
      .refine((list) => new Set(list.map((w) => w.id)).size === list.length, 'Widgets must be unique'),
  })
  .strict();

export const assetKindSchema = z.enum(BRANDING_ASSETS);

/** Content-sniffed raster type (never SVG or HTML); ICO is accepted for the favicon only. */
export function sniffBrandingType(kind: string, data: Buffer): string | null {
  if (kind === 'favicon' && data.length >= 22 && data.readUInt32LE(0) === 0x00010000) return 'image/x-icon';
  return sniffIconType(data);
}
