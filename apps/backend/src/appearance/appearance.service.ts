import { BadRequestException, Injectable, PayloadTooLargeException } from '@nestjs/common';
import { type AppearanceSettings, BRANDING_ASSET_LIMITS, type BrandingAssetKind, DEFAULT_APPEARANCE, type DashboardLayout, normalizeDashboardLayout } from '@mnm/shared-types';
import type { Request } from 'express';
import { AuditService, userActor } from '../audit/audit.service';
import type { AuthenticatedUser } from '../common/auth-context';
import { sha256Hex } from '../common/crypto';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { networkSettingsSchema, SETTING_KEYS, SettingsService } from '../settings/settings.service';
import { appearanceSchema, sniffBrandingType } from './appearance';

/** Branding, colours and layouts: settings in system_settings, images in branding_assets. */
@Injectable()
export class AppearanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
  ) {}

  async getSettings(): Promise<AppearanceSettings> {
    const parsed = appearanceSchema.safeParse((await this.settings.get<unknown>(SETTING_KEYS.APPEARANCE)) ?? {});
    return parsed.success ? parsed.data : DEFAULT_APPEARANCE;
  }

  /** Public: the login page needs it before anyone is signed in. Contains no internal data. */
  async publicAppearance() {
    const [appearance, network, initialized, assets] = await Promise.all([
      this.getSettings(),
      this.settings.getNetwork(),
      this.settings.get<unknown>(SETTING_KEYS.NETWORK),
      this.prisma.brandingAsset.findMany({ select: { kind: true, hash: true } }),
    ]);
    return {
      ...appearance,
      network: initialized ? { name: network.name, description: network.description } : null,
      assets: Object.fromEntries(assets.map((a) => [a.kind, `/api/appearance/assets/${a.kind}?v=${a.hash}`])),
    };
  }

  async save(next: AppearanceSettings, network: { name: string; description: string } | undefined, actor: AuthenticatedUser, ipAddress: string | null) {
    const before = await this.getSettings();
    await this.prisma.$transaction(async (tx) => {
      await this.settings.set(SETTING_KEYS.APPEARANCE, next as unknown as Prisma.InputJsonObject, actor.id, tx);
      if (network) await this.settings.set(SETTING_KEYS.NETWORK, networkSettingsSchema.parse({ ...(await this.settings.getNetwork()), ...network }), actor.id, tx);
      await this.audit.record(
        {
          actor: userActor(actor),
          action: 'appearance.updated',
          targetType: 'setting',
          targetId: SETTING_KEYS.APPEARANCE,
          metadata: { before, after: next, ...(network ? { network } : {}) } as unknown as Prisma.InputJsonObject,
          ipAddress,
        },
        tx,
      );
    });
    this.realtime.publish({ type: 'appearance.updated' });
    return this.publicAppearance();
  }

  async setAsset(kind: BrandingAssetKind, req: Request, actor: AuthenticatedUser, ipAddress: string | null) {
    const data = await readBody(req, BRANDING_ASSET_LIMITS[kind]);
    const mimeType = sniffBrandingType(kind, data);
    if (!mimeType) throw new BadRequestException({ code: 'INVALID_IMAGE', message: 'Images must be PNG, WebP, GIF or JPEG files (favicons also ICO)' });
    const row = { data: new Uint8Array(data), mimeType, hash: sha256Hex(data.toString('base64')).slice(0, 16), updatedByUserId: actor.id };
    await this.prisma.$transaction(async (tx) => {
      await tx.brandingAsset.upsert({ where: { kind }, create: { kind, ...row }, update: row, select: { kind: true } });
      await this.audit.record({ actor: userActor(actor), action: 'appearance.asset_uploaded', targetType: 'branding_asset', targetId: kind, metadata: { mimeType, bytes: data.length }, ipAddress }, tx);
    });
    this.realtime.publish({ type: 'appearance.updated' });
    return this.publicAppearance();
  }

  async removeAsset(kind: BrandingAssetKind, actor: AuthenticatedUser, ipAddress: string | null) {
    const { count } = await this.prisma.brandingAsset.deleteMany({ where: { kind } });
    if (count) {
      await this.audit.record({ actor: userActor(actor), action: 'appearance.asset_removed', targetType: 'branding_asset', targetId: kind, ipAddress });
      this.realtime.publish({ type: 'appearance.updated' });
    }
    return this.publicAppearance();
  }

  async asset(kind: BrandingAssetKind): Promise<{ data: Buffer; type: string } | null> {
    const row = await this.prisma.brandingAsset.findUnique({ where: { kind }, select: { data: true, mimeType: true } });
    return row ? { data: Buffer.from(row.data), type: row.mimeType } : null;
  }

  // ── Dashboard layout ─────────────────────────────────────────

  async defaultLayout(): Promise<DashboardLayout> {
    return normalizeDashboardLayout(await this.settings.get<DashboardLayout>(SETTING_KEYS.DASHBOARD_LAYOUT));
  }

  async layoutFor(userId: string) {
    const [network, row] = await Promise.all([this.defaultLayout(), this.prisma.dashboardLayoutPreference.findUnique({ where: { userId } })]);
    const personal = row ? normalizeDashboardLayout(row.layout as unknown as DashboardLayout) : null;
    return { layout: personal ?? network, networkDefault: network, personal: personal !== null };
  }

  async saveLayout(userId: string, layout: DashboardLayout) {
    const value = normalizeDashboardLayout(layout) as unknown as Prisma.InputJsonObject;
    await this.prisma.dashboardLayoutPreference.upsert({ where: { userId }, create: { userId, layout: value }, update: { layout: value } });
    return this.layoutFor(userId);
  }

  async resetLayout(userId: string) {
    await this.prisma.dashboardLayoutPreference.deleteMany({ where: { userId } });
    return this.layoutFor(userId);
  }

  async saveDefaultLayout(layout: DashboardLayout, actor: AuthenticatedUser, ipAddress: string | null) {
    const value = normalizeDashboardLayout(layout);
    await this.prisma.$transaction(async (tx) => {
      await this.settings.set(SETTING_KEYS.DASHBOARD_LAYOUT, value as unknown as Prisma.InputJsonObject, actor.id, tx);
      await this.audit.record({ actor: userActor(actor), action: 'appearance.default_layout_updated', targetType: 'setting', targetId: SETTING_KEYS.DASHBOARD_LAYOUT, metadata: value as unknown as Prisma.InputJsonObject, ipAddress }, tx);
    });
    return this.layoutFor(actor.id);
  }
}

/** Reads a raw upload after authentication, aborting as soon as it exceeds the limit. */
export async function readBody(req: Request, limit: number): Promise<Buffer> {
  const tooLarge = () => new PayloadTooLargeException({ code: 'IMAGE_TOO_LARGE', message: `The image may be at most ${Math.floor(limit / 1024)} KB` });
  if (Number(req.headers['content-length'] ?? 0) > limit) throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
