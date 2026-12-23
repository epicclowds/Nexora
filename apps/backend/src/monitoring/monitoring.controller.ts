import { Body, Controller, ForbiddenException, Get, HttpCode, Param, ParseIntPipe, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { hasPermission, PERMISSIONS } from '@mnm/shared-types';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { SkipCsrf } from '../auth/guards';
import { type AuthenticatedUser, clientIp, CurrentUser, Public, RequirePermissions } from '../common/auth-context';
import { ZodBody, ZodQuery } from '../common/zod';
import type { ChatLog, CommandLog } from '../generated/prisma/client';
import { type PluginRequest, PluginAuthGuard } from '../plugin-api/plugin-auth.guard';
import { uuidSchema } from '../plugin-api/plugin-events';
import { chatFilterSchema, chatQuerySchema, commandFilterSchema, commandQuerySchema, csvCell, exportFormatSchema } from './log-query';
import { loggingSettingsSchema, withoutRetention } from './logging-settings';
import { logBatchSchema, MonitoringService, serializeChat, serializeCommand } from './monitoring.service';

const liveQuerySchema = z.object({ after: z.string().regex(/^\d{1,20}$/).optional() });
const chatExportSchema = chatFilterSchema.extend(exportFormatSchema);
const commandExportSchema = commandFilterSchema.extend(exportFormatSchema);
const eraseSchema = z
  .object({
    kinds: z.array(z.enum(['chat', 'commands'])).min(1).max(2),
    mode: z.enum(['DELETE', 'ANONYMIZE']),
    playerUuid: uuidSchema.optional(),
    before: z.coerce.date().optional(),
  })
  .strict();

const CHAT_COLUMNS = ['at', 'username', 'playerUuid', 'message', 'originalMessage', 'status', 'channel', 'scope', 'source', 'server', 'group', 'instanceId'] as const;
const COMMAND_COLUMNS = ['at', 'executorName', 'executorUuid', 'executorType', 'command', 'arguments', 'status', 'source', 'server', 'group', 'instanceId'] as const;

@ApiTags('monitoring')
@Controller('monitoring')
export class MonitoringController {
  constructor(private readonly monitoring: MonitoringService) {}

  @Get('chat')
  @RequirePermissions(PERMISSIONS.MONITORING_CHAT_VIEW)
  @ZodQuery(chatQuerySchema)
  async chat(@CurrentUser() user: AuthenticatedUser, @Query() query: z.infer<typeof chatQuerySchema>, @Req() req: Request) {
    await this.monitoring.auditAccess(user, 'monitoring.chat_viewed', query, clientIp(req));
    return this.monitoring.chat(query, query.cursor, query.limit);
  }

  /** Newest messages for the live view; `after` is the highest id the client already has. */
  @Get('chat/live')
  @RequirePermissions(PERMISSIONS.MONITORING_CHAT_LIVE)
  @ZodQuery(liveQuerySchema)
  async live(@CurrentUser() user: AuthenticatedUser, @Query() query: z.infer<typeof liveQuerySchema>, @Req() req: Request) {
    const settings = await this.monitoring.getSettings();
    if (!settings.chat.enabled || !settings.chat.liveEnabled) throw new ForbiddenException({ code: 'LIVE_CHAT_DISABLED', message: 'Live chat monitoring is disabled' });
    await this.monitoring.auditAccess(user, 'monitoring.chat_live_viewed', {}, clientIp(req));
    return this.monitoring.liveChat(query.after ? BigInt(query.after) : null);
  }

  @Get('chat/export')
  @RequirePermissions(PERMISSIONS.MONITORING_CHAT_VIEW, PERMISSIONS.MONITORING_CHAT_EXPORT)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ZodQuery(chatExportSchema)
  async exportChat(@CurrentUser() user: AuthenticatedUser, @Query() query: z.infer<typeof chatExportSchema>, @Req() req: Request, @Res() res: Response) {
    await this.monitoring.auditAccess(user, 'monitoring.chat_exported', query, clientIp(req), true);
    await this.stream(res, 'chat', query.format, CHAT_COLUMNS, this.monitoring.exportRows('chat', query), (row) => serializeChat(row as ChatLog));
  }

  @Get('commands')
  @RequirePermissions(PERMISSIONS.MONITORING_COMMANDS_VIEW)
  @ZodQuery(commandQuerySchema)
  async commands(@CurrentUser() user: AuthenticatedUser, @Query() query: z.infer<typeof commandQuerySchema>, @Req() req: Request) {
    await this.monitoring.auditAccess(user, 'monitoring.commands_viewed', query, clientIp(req));
    return this.monitoring.commands(query, query.cursor, query.limit);
  }

  @Get('commands/export')
  @RequirePermissions(PERMISSIONS.MONITORING_COMMANDS_VIEW, PERMISSIONS.MONITORING_COMMANDS_EXPORT)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ZodQuery(commandExportSchema)
  async exportCommands(@CurrentUser() user: AuthenticatedUser, @Query() query: z.infer<typeof commandExportSchema>, @Req() req: Request, @Res() res: Response) {
    await this.monitoring.auditAccess(user, 'monitoring.commands_exported', query, clientIp(req), true);
    await this.stream(res, 'commands', query.format, COMMAND_COLUMNS, this.monitoring.exportRows('commands', query), (row) => serializeCommand(row as CommandLog));
  }

  @Get('commands/:id')
  @RequirePermissions(PERMISSIONS.MONITORING_COMMANDS_VIEW)
  async command(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    await this.monitoring.auditAccess(user, 'monitoring.commands_viewed', { details: true }, clientIp(req));
    return this.monitoring.command(BigInt(id), user);
  }

  /** Groups and server names for the filters (either log permission). */
  @Get('filters')
  filters(@CurrentUser() user: AuthenticatedUser) {
    requireAny(user, [PERMISSIONS.MONITORING_CHAT_VIEW, PERMISSIONS.MONITORING_CHAT_LIVE, PERMISSIONS.MONITORING_COMMANDS_VIEW, PERMISSIONS.MONITORING_LOGGING_SETTINGS]);
    return this.monitoring.filterOptions();
  }

  @Get('settings')
  settings(@CurrentUser() user: AuthenticatedUser) {
    requireAny(user, [PERMISSIONS.MONITORING_LOGGING_SETTINGS, PERMISSIONS.MONITORING_LOGGING_RETENTION]);
    return this.monitoring.getSettings();
  }

  /** What is logged needs monitoring.logging.settings, retention periods monitoring.logging.retention. */
  @Put('settings')
  @ZodBody(loggingSettingsSchema)
  async updateSettings(@CurrentUser() user: AuthenticatedUser, @Body() body: z.infer<typeof loggingSettingsSchema>, @Req() req: Request) {
    requireAny(user, [PERMISSIONS.MONITORING_LOGGING_SETTINGS, PERMISSIONS.MONITORING_LOGGING_RETENTION]);
    const current = await this.monitoring.getSettings();
    if (withoutRetention(current) !== withoutRetention(body)) requireAny(user, [PERMISSIONS.MONITORING_LOGGING_SETTINGS]);
    if (current.chat.retentionDays !== body.chat.retentionDays || current.commands.retentionDays !== body.commands.retentionDays) requireAny(user, [PERMISSIONS.MONITORING_LOGGING_RETENTION]);
    return this.monitoring.saveSettings(body, user, clientIp(req));
  }

  /** Which connected servers record what, with their queue pressure. */
  @Get('status')
  @RequirePermissions(PERMISSIONS.MONITORING_LOGGING_SETTINGS)
  status() {
    return this.monitoring.collectionStatus();
  }

  /** Deletes or anonymises logs – of one player, older than a date, or all. */
  @Post('erase')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.MONITORING_LOGGING_RETENTION)
  @ZodBody(eraseSchema)
  erase(@CurrentUser() user: AuthenticatedUser, @Body() body: z.infer<typeof eraseSchema>, @Req() req: Request) {
    return this.monitoring.erase(body, user, clientIp(req));
  }

  private async stream(res: Response, kind: string, format: 'csv' | 'json', columns: readonly string[], batches: AsyncGenerator<(ChatLog | CommandLog)[]>, map: (row: ChatLog | CommandLog) => Record<string, unknown>) {
    res.setHeader('Content-Type', format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="nexora-${kind}-${new Date().toISOString().slice(0, 10)}.${format}"`);
    res.setHeader('Cache-Control', 'no-store');
    let first = true;
    // The byte order mark makes spreadsheets read the file as UTF-8.
    res.write(format === 'csv' ? `\uFEFF${columns.join(',')}\r\n` : '[');
    try {
      for await (const rows of batches) {
        if (res.destroyed) return;
        const lines = rows.map((row) => {
          const item = map(row);
          const values = columns.map((c) => item[c] as string | null);
          return format === 'csv' ? `${values.map(csvCell).join(',')}\r\n` : `${first && !(first = false) ? '' : ','}${JSON.stringify(Object.fromEntries(columns.map((c, i) => [c, values[i]])))}\n`;
        });
        if (!res.write(lines.join(''))) await new Promise<void>((resolve) => {
          res.once('drain', resolve);
          res.once('close', resolve);
        });
      }
      res.end(format === 'json' ? ']' : '');
    } catch (err) {
      // The headers are out: abort the download instead of finishing a truncated file.
      res.destroy(err as Error);
    }
  }
}

function requireAny(user: AuthenticatedUser, permissions: string[]): void {
  if (!permissions.some((p) => hasPermission(user.permissions, p))) throw new ForbiddenException({ code: 'FORBIDDEN', message: `Missing permission: ${permissions.join(' or ')}` });
}

/** Signed log batches from the Velocity and Paper plugins. */
@ApiTags('plugin')
@Public()
@SkipCsrf()
@UseGuards(PluginAuthGuard)
@Throttle({ default: { limit: 1200, ttl: 60_000 } })
@Controller('plugin/v1/logs')
export class PluginLogsController {
  constructor(private readonly monitoring: MonitoringService) {}

  @Post()
  @HttpCode(200)
  @ZodBody(logBatchSchema)
  logs(@Req() req: PluginRequest, @Body() body: z.infer<typeof logBatchSchema>) {
    return this.monitoring.ingest(req.pluginServer!, body);
  }
}
