import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, Put, Req, Res } from '@nestjs/common';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import { type BrandingAssetKind, PERMISSIONS } from '@mnm/shared-types';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { type AuthenticatedUser, clientIp, CurrentUser, Public, RequirePermissions } from '../common/auth-context';
import { ZodBody } from '../common/zod';
import { networkSettingsSchema } from '../settings/settings.service';
import { appearanceSchema, assetKindSchema, layoutSchema } from './appearance';
import { AppearanceService } from './appearance.service';

const updateSchema = z.object({ settings: appearanceSchema, network: networkSettingsSchema.pick({ name: true, description: true }).optional() }).strict();

function assetKind(raw: string): BrandingAssetKind {
  const parsed = assetKindSchema.safeParse(raw);
  if (!parsed.success) throw new NotFoundException({ code: 'ASSET_NOT_FOUND', message: 'Unknown branding asset' });
  return parsed.data;
}

/** Settings → Appearance & branding (dashboard.manage). Reading is public: the login page uses it. */
@ApiTags('appearance')
@Controller('appearance')
export class AppearanceController {
  constructor(private readonly appearance: AppearanceService) {}

  @Get()
  @Public()
  get() {
    return this.appearance.publicAppearance();
  }

  @Put()
  @RequirePermissions(PERMISSIONS.DASHBOARD_MANAGE)
  @ZodBody(updateSchema)
  save(@CurrentUser() user: AuthenticatedUser, @Body() body: z.infer<typeof updateSchema>, @Req() req: Request) {
    return this.appearance.save(body.settings, body.network, user, clientIp(req));
  }

  @Get('assets/:kind')
  @Public()
  async asset(@Param('kind') raw: string, @Res() res: Response) {
    const asset = await this.appearance.asset(assetKind(raw));
    if (!asset) throw new NotFoundException({ code: 'ASSET_NOT_FOUND', message: 'No image uploaded' });
    res.setHeader('Content-Type', asset.type);
    // The URL contains the content hash.
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Content-Disposition', 'inline');
    res.send(asset.data);
  }

  /** The request body is the image itself (Content-Type: image/…). */
  @Put('assets/:kind')
  @RequirePermissions(PERMISSIONS.DASHBOARD_MANAGE)
  @ApiConsumes('image/png', 'image/webp', 'image/gif', 'image/jpeg', 'image/x-icon')
  upload(@CurrentUser() user: AuthenticatedUser, @Param('kind') raw: string, @Req() req: Request) {
    // Other content types may already have been consumed by the JSON/form parsers.
    if (!/^image\//i.test(req.headers['content-type'] ?? '')) throw new BadRequestException({ code: 'INVALID_IMAGE', message: 'Send the image as the request body with an image/* content type' });
    return this.appearance.setAsset(assetKind(raw), req, user, clientIp(req));
  }

  @Delete('assets/:kind')
  @RequirePermissions(PERMISSIONS.DASHBOARD_MANAGE)
  remove(@CurrentUser() user: AuthenticatedUser, @Param('kind') raw: string, @Req() req: Request) {
    return this.appearance.removeAsset(assetKind(raw), user, clientIp(req));
  }
}

/** Overview widgets: personal layout of the signed-in user and the network default. */
@ApiTags('dashboard')
@Controller('dashboard/layout')
export class DashboardLayoutController {
  constructor(private readonly appearance: AppearanceService) {}

  @Get()
  get(@CurrentUser() user: AuthenticatedUser) {
    return this.appearance.layoutFor(user.id);
  }

  @Put()
  @ZodBody(layoutSchema)
  save(@CurrentUser() user: AuthenticatedUser, @Body() body: z.infer<typeof layoutSchema>) {
    return this.appearance.saveLayout(user.id, body);
  }

  @Delete()
  reset(@CurrentUser() user: AuthenticatedUser) {
    return this.appearance.resetLayout(user.id);
  }

  @Put('default')
  @RequirePermissions(PERMISSIONS.DASHBOARD_MANAGE)
  @ZodBody(layoutSchema)
  saveDefault(@CurrentUser() user: AuthenticatedUser, @Body() body: z.infer<typeof layoutSchema>, @Req() req: Request) {
    return this.appearance.saveDefaultLayout(body, user, clientIp(req));
  }
}
