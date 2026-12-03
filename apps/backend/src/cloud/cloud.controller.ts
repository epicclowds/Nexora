import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { PERMISSIONS } from '@mnm/shared-types';
import type { Request } from 'express';
import { z } from 'zod';
import { SkipCsrf } from '../auth/guards';
import { type AuthenticatedUser, clientIp, CurrentUser, Public, RequirePermissions } from '../common/auth-context';
import { ZodBody } from '../common/zod';
import { userActor } from '../audit/audit.service';
import { PluginAuthGuard, type PluginRequest } from '../plugin-api/plugin-auth.guard';
import { SIGNATURE_HEADERS } from '../plugin-api/plugin-signature';
import { groupInputSchema, groupUpdateSchema, type GroupInput, instanceRegistrationSchema, type InstanceRegistration } from './cloud-policy';
import { CloudService } from './cloud.service';

const keySchema = z.object({ label: z.string().trim().max(64).nullish(), expiresInDays: z.number().int().min(1).max(3650).nullish() }).strict();
const revokeKeySchema = z.object({ stopInstances: z.boolean().default(false) }).strict();
const assignSchema = z.object({ groupId: z.string().max(32).nullable() }).strict();

/** Dashboard: server groups, cloud template enrollment and dynamic instances. */
@ApiTags('cloud')
@Controller('cloud')
export class CloudController {
  constructor(private readonly cloud: CloudService) {}

  @Get('groups')
  @RequirePermissions(PERMISSIONS.SERVERS_VIEW)
  groups() {
    return this.cloud.listGroups();
  }

  @Post('groups')
  @RequirePermissions(PERMISSIONS.SERVERS_MANAGE)
  @ZodBody(groupInputSchema)
  createGroup(@CurrentUser() actor: AuthenticatedUser, @Body() body: GroupInput, @Req() req: Request) {
    return this.cloud.createGroup(body, userActor(actor), clientIp(req));
  }

  @Get('groups/:id')
  @RequirePermissions(PERMISSIONS.SERVERS_VIEW)
  group(@Param('id') id: string) {
    return this.cloud.groupDetail(id);
  }

  @Patch('groups/:id')
  @RequirePermissions(PERMISSIONS.SERVERS_MANAGE)
  @ZodBody(groupUpdateSchema)
  updateGroup(@CurrentUser() actor: AuthenticatedUser, @Param('id') id: string, @Body() body: Partial<GroupInput>, @Req() req: Request) {
    return this.cloud.updateGroup(id, body, userActor(actor), clientIp(req));
  }

  @Delete('groups/:id')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SERVERS_MANAGE)
  async deleteGroup(@CurrentUser() actor: AuthenticatedUser, @Param('id') id: string, @Req() req: Request) {
    await this.cloud.deleteGroup(id, userActor(actor), clientIp(req));
    return { ok: true };
  }

  @Post('groups/:id/keys')
  @RequirePermissions(PERMISSIONS.SERVERS_MANAGE)
  @ZodBody(keySchema)
  createKey(@CurrentUser() actor: AuthenticatedUser, @Param('id') id: string, @Body() body: z.infer<typeof keySchema>, @Req() req: Request) {
    return this.cloud.createKey(id, body, userActor(actor), clientIp(req));
  }

  @Post('groups/:id/keys/:keyId/revoke')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SERVERS_MANAGE)
  @ZodBody(revokeKeySchema)
  revokeKey(@CurrentUser() actor: AuthenticatedUser, @Param('id') id: string, @Param('keyId') keyId: string, @Body() body: z.infer<typeof revokeKeySchema>, @Req() req: Request) {
    return this.cloud.revokeKey(id, keyId, body.stopInstances, userActor(actor), clientIp(req));
  }

  @Get('instances')
  @RequirePermissions(PERMISSIONS.SERVERS_VIEW)
  instances(@Query('state') state?: string) {
    return this.cloud.listInstances(state === 'ended' ? 'ended' : 'active');
  }

  @Get('instances/:id/events')
  @RequirePermissions(PERMISSIONS.SERVERS_VIEW)
  instanceEvents(@Param('id') id: string) {
    return this.cloud.instanceEvents(id);
  }

  @Post('instances/:id/revoke')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SERVERS_MANAGE)
  async revokeInstance(@CurrentUser() actor: AuthenticatedUser, @Param('id') id: string, @Req() req: Request) {
    await this.cloud.revokeInstance(id, userActor(actor), clientIp(req));
    return { ok: true };
  }

  @Patch('servers/:id/group')
  @RequirePermissions(PERMISSIONS.SERVERS_MANAGE)
  @ZodBody(assignSchema)
  async assign(@CurrentUser() actor: AuthenticatedUser, @Param('id') id: string, @Body() body: z.infer<typeof assignSchema>, @Req() req: Request) {
    await this.cloud.assignStaticServer(id, body.groupId, userActor(actor), clientIp(req));
    return { ok: true };
  }
}

/**
 * Registration of dynamic instances. Signed with the template's enrollment key
 * (same HMAC scheme as the plugin API, single-use nonce); rate-limited per
 * address and per key.
 */
@ApiTags('plugin')
@ApiHeader({ name: 'X-MNM-Key-Id', required: true, description: 'Enrollment key id (nxe_…)' })
@Public()
@SkipCsrf()
@Controller('plugin/v1/instances')
export class CloudRegistrationController {
  constructor(private readonly cloud: CloudService) {}

  @Post('register')
  @HttpCode(201)
  @Throttle({ default: { limit: 60, ttl: 60_000, blockDuration: 120_000 } })
  @ZodBody(instanceRegistrationSchema)
  register(@Req() req: PluginRequest, @Body() body: InstanceRegistration) {
    return this.cloud.register(
      {
        method: req.method,
        path: req.originalUrl,
        headers: {
          keyId: req.header(SIGNATURE_HEADERS.keyId),
          timestamp: req.header(SIGNATURE_HEADERS.timestamp),
          nonce: req.header(SIGNATURE_HEADERS.nonce),
          signature: req.header(SIGNATURE_HEADERS.signature),
        },
        body: req.rawBody ?? Buffer.alloc(0),
        ip: clientIp(req),
      },
      body,
    );
  }
}

/** Lifecycle notifications of a registered instance (signed with its own credential). */
@ApiTags('plugin')
@Public()
@SkipCsrf()
@UseGuards(PluginAuthGuard)
@Throttle({ default: { limit: 120, ttl: 60_000 } })
@Controller('plugin/v1/instances')
export class CloudLifecycleController {
  constructor(private readonly cloud: CloudService) {}

  /** Sent when the server begins shutting down; /plugin/v1/shutdown follows once pending data is delivered. */
  @Post('stopping')
  @HttpCode(200)
  async stopping(@Req() req: PluginRequest) {
    await this.cloud.onStopping(req.pluginServer!.id);
    return { ok: true };
  }
}
