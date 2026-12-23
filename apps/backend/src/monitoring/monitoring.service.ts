import { Injectable, NotFoundException } from '@nestjs/common';
import {
  CHAT_LOG_STATUSES,
  COMMAND_LOG_STATUSES,
  EXECUTOR_TYPES,
  hasPermission,
  MAX_CHAT_LENGTH,
  normalizeCommandName,
  PERMISSIONS,
  redactChatMessage,
  redactCommand,
} from '@mnm/shared-types';
import { z } from 'zod';
import { AuditService, userActor } from '../audit/audit.service';
import type { AuthenticatedUser } from '../common/auth-context';
import { sha256Hex } from '../common/crypto';
import { type ChatLog, type CommandLog, Prisma, PunishmentSource, ServerStatus, ServerType } from '../generated/prisma/client';
import type { HeartbeatInput } from '../plugin-api/plugin-events';
import type { PluginServer } from '../plugin-api/plugin-auth.guard';
import { instantSchema, uuidSchema } from '../plugin-api/plugin-events';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { RedisService } from '../redis/redis.service';
import { SETTING_KEYS, SettingsService } from '../settings/settings.service';
import { before, type ChatFilter, chatWhere, type CommandFilter, commandWhere, type Cursor, cursorOf } from './log-query';
import { DEFAULT_LOGGING_SETTINGS, groupEnabled, isExcludedCommand, type LoggingSettings, loggingSettingsSchema, pluginLoggingPolicy } from './logging-settings';

/** Shortens text; the UTF-8 round trip replaces lone surrogates, which MySQL would reject. */
const clip = (max: number) => (v: string) => Buffer.from(v.slice(0, max), 'utf8').toString('utf8');
const name = z.string().max(256).transform(clip(64));

export const chatEntrySchema = z.object({
  id: uuidSchema,
  at: instantSchema,
  uuid: uuidSchema,
  username: z.string().min(1).max(64).transform(clip(32)),
  message: z.string().max(16_384),
  original: z.string().max(16_384).optional(),
  status: z.enum(CHAT_LOG_STATUSES),
  channel: name.optional(),
  scope: z.enum(['GLOBAL', 'LOCAL']).optional(),
  integration: name.optional(),
});
export const commandEntrySchema = z.object({
  id: uuidSchema,
  at: instantSchema,
  uuid: uuidSchema.optional(),
  executor: name.optional(),
  executorType: z.enum(EXECUTOR_TYPES),
  command: z.string().min(1).max(256),
  arguments: z.string().max(16_384).optional(),
  status: z.enum(COMMAND_LOG_STATUSES),
});
/** Entries are validated one by one: a malformed one never blocks the rest of the batch. */
export const logBatchSchema = z.object({ chat: z.array(z.unknown()).max(200).default([]), commands: z.array(z.unknown()).max(200).default([]) });

const ACCESS_AUDIT_SECONDS = 15 * 60;
const QUEUE_STATE_SECONDS = 180;
const DELETE_BATCH = 5_000;
const EXPORT_BATCH = 1_000;
export const EXPORT_LIMIT = 50_000;
const LIVE_LIMIT = 100;
/** Commits may become visible slightly out of id order: re-read a few entries (the client drops duplicates). */
const LIVE_OVERLAP = 50n;

/** Proxy commands that create or change punishments (for "related moderation action"). */
const MODERATION_COMMANDS = new Set(['ban', 'tempban', 'mute', 'tempmute', 'kick', 'warn']);
const REVOKE_COMMANDS = new Set(['unban', 'unmute']);

@Injectable()
export class MonitoringService {
  private cache: { value: LoggingSettings; at: number } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly redis: RedisService,
    private readonly realtime: RealtimeService,
    private readonly audit: AuditService,
  ) {}

  // ── Settings ─────────────────────────────────────────────────

  async getSettings(): Promise<LoggingSettings> {
    if (this.cache && Date.now() - this.cache.at < 5_000) return this.cache.value;
    const parsed = loggingSettingsSchema.safeParse((await this.settings.get<unknown>(SETTING_KEYS.LOGGING)) ?? {});
    // Unreadable settings fail closed: nothing is logged.
    const value = parsed.success ? parsed.data : DEFAULT_LOGGING_SETTINGS;
    this.cache = { value, at: Date.now() };
    return value;
  }

  async saveSettings(next: LoggingSettings, actor: AuthenticatedUser, ipAddress: string | null): Promise<LoggingSettings> {
    const previous = await this.getSettings();
    await this.prisma.$transaction(async (tx) => {
      await this.settings.set(SETTING_KEYS.LOGGING, next, actor.id, tx);
      await this.audit.record({ actor: userActor(actor), action: 'monitoring.settings_updated', targetType: 'setting', targetId: SETTING_KEYS.LOGGING, metadata: { before: previous, after: next }, ipAddress }, tx);
    });
    this.cache = null;
    return next;
  }

  /** Part of the heartbeat response of every server. */
  async policyFor(groupId: string | null) {
    return pluginLoggingPolicy(await this.getSettings(), groupId);
  }

  // ── Ingestion ────────────────────────────────────────────────

  async ingest(server: PluginServer, batch: z.infer<typeof logBatchSchema>) {
    const settings = await this.getSettings();
    let rejected = 0;
    const parse = <T extends z.ZodType>(schema: T, list: unknown[]): z.infer<T>[] =>
      list.flatMap((raw) => {
        const result = schema.safeParse(raw);
        if (!result.success) rejected++;
        return result.success ? [result.data] : [];
      });
    // Only backend servers see chat; the settings are enforced here as well (a plugin may still hold older ones).
    const chatAllowed = server.type === ServerType.PAPER && settings.chat.enabled && groupEnabled(settings.chat.groupIds, server.groupId);
    const commandsAllowed = settings.commands.enabled && groupEnabled(settings.commands.groupIds, server.groupId);
    const chat = chatAllowed ? parse(chatEntrySchema, batch.chat).filter((e) => settings.chat.recordCancelled || e.status !== 'CANCELLED') : [];
    const commands = commandsAllowed
      ? parse(commandEntrySchema, batch.commands).filter((e) => (e.status === 'DENIED' ? settings.commands.recordDenied : settings.commands.recordAllowed) && !isExcludedCommand(settings, normalizeCommandName(e.command)))
      : [];
    if (!chat.length && !commands.length) return { stored: 0, rejected };

    const origin = await this.prisma.server.findUnique({ where: { id: server.id }, select: { instanceId: true, group: { select: { id: true, name: true } } } });
    const where = { serverId: server.id, serverName: server.name, groupId: origin?.group?.id ?? null, groupName: origin?.group?.name ?? null, instanceId: origin?.instanceId ?? null };
    const limit = Math.min(settings.chat.maxMessageLength, MAX_CHAT_LENGTH);

    let stored = 0;
    if (chat.length) {
      // INSERT IGNORE on the unique event id: retried batches are no-ops.
      const result = await this.prisma.chatLog.createMany({
        skipDuplicates: true,
        data: chat.map((e) => {
          const message = redactChatMessage(clip(limit)(e.message)).message;
          const original = e.original === undefined ? null : redactChatMessage(clip(limit)(e.original)).message;
          return {
            ...where,
            eventId: e.id,
            playerUuid: e.uuid,
            username: e.username,
            message,
            originalMessage: original === message ? null : original,
            status: e.status,
            channel: e.channel ?? null,
            scope: e.scope ?? null,
            source: e.integration ?? 'MINECRAFT',
            at: e.at,
          };
        }),
      });
      stored += result.count;
      if (result.count && settings.chat.liveEnabled) this.realtime.publish({ type: 'chat.logged' });
    }
    if (commands.length) {
      const result = await this.prisma.commandLog.createMany({
        skipDuplicates: true,
        data: commands.flatMap((e) => {
          const safe = redactCommand(e.command, e.arguments, settings.commands);
          if (!safe.name) return [];
          return [
            {
              ...where,
              eventId: e.id,
              executorUuid: e.uuid ?? null,
              executorName: e.executor ?? null,
              executorType: e.executorType,
              commandName: safe.name,
              arguments: safe.arguments,
              redacted: safe.redacted || (safe.arguments?.includes('[REDACTED]') ?? false),
              source: server.type === ServerType.VELOCITY ? 'PROXY' : 'SERVER',
              status: e.status,
              at: e.at,
            },
          ];
        }),
      });
      stored += result.count;
    }
    return { stored, rejected };
  }

  /** Queue pressure reported with heartbeats (short-lived; only for the status table). */
  async recordQueue(serverId: string, queue: NonNullable<HeartbeatInput['logQueue']>): Promise<void> {
    await this.redis.client.set(`mnm:log-queue:${serverId}`, JSON.stringify(queue), 'EX', QUEUE_STATE_SECONDS);
  }

  async collectionStatus() {
    const [settings, servers] = await Promise.all([
      this.getSettings(),
      this.prisma.server.findMany({
        where: { enabled: true, status: ServerStatus.ONLINE, activeName: { not: null } },
        select: { id: true, name: true, type: true, groupId: true, pluginVersion: true, group: { select: { name: true } } },
        orderBy: { name: 'asc' },
        take: 500,
      }),
    ]);
    const queues = servers.length ? await this.redis.client.mget(servers.map((s) => `mnm:log-queue:${s.id}`)) : [];
    return servers.map((s, i) => ({
      id: s.id,
      name: s.name,
      type: s.type,
      group: s.group?.name ?? null,
      pluginVersion: s.pluginVersion,
      chat: s.type === ServerType.PAPER && settings.chat.enabled && groupEnabled(settings.chat.groupIds, s.groupId),
      commands: settings.commands.enabled && groupEnabled(settings.commands.groupIds, s.groupId),
      // Null: the plugin does not support logging yet or has not reported.
      queue: queues[i] ? (JSON.parse(queues[i]) as NonNullable<HeartbeatInput['logQueue']>) : null,
    }));
  }

  // ── Reading ──────────────────────────────────────────────────

  async chat(filter: ChatFilter, cursor: Cursor | undefined, limit: number) {
    const rows = await this.prisma.chatLog.findMany({ where: { AND: [chatWhere(filter), before(cursor)] }, orderBy: [{ at: 'desc' }, { id: 'desc' }], take: limit + 1 });
    const items = rows.slice(0, limit);
    return { items: items.map(serializeChat), nextCursor: rows.length > limit ? cursorOf(items[items.length - 1]) : null };
  }

  async liveChat(after: bigint | null) {
    const rows = await this.prisma.chatLog.findMany({ where: after === null ? {} : { id: { gt: after > LIVE_OVERLAP ? after - LIVE_OVERLAP : 0n } }, orderBy: { id: 'desc' }, take: LIVE_LIMIT });
    return { items: rows.map(serializeChat) };
  }

  async commands(filter: CommandFilter, cursor: Cursor | undefined, limit: number) {
    const rows = await this.prisma.commandLog.findMany({ where: { AND: [commandWhere(filter), before(cursor)] }, orderBy: [{ at: 'desc' }, { id: 'desc' }], take: limit + 1 });
    const items = rows.slice(0, limit);
    return { items: items.map(serializeCommand), nextCursor: rows.length > limit ? cursorOf(items[items.length - 1]) : null };
  }

  async command(id: bigint, viewer: AuthenticatedUser) {
    const row = await this.prisma.commandLog.findUnique({ where: { id } });
    if (!row) throw new NotFoundException({ code: 'LOG_NOT_FOUND', message: 'Log entry not found' });
    return { ...serializeCommand(row), relatedPunishment: hasPermission(viewer.permissions, PERMISSIONS.PUNISHMENTS_HISTORY) ? await this.relatedPunishment(row) : null };
  }

  /** The punishment the same player issued (or revoked) by command within seconds of this entry. */
  private async relatedPunishment(row: CommandLog) {
    if (row.source !== 'PROXY' || row.status !== 'HANDLED' || !row.executorUuid) return null;
    const window = { gte: new Date(row.at.getTime() - 2_000), lte: new Date(row.at.getTime() + 15_000) };
    const where: Prisma.PunishmentWhereInput | null = MODERATION_COMMANDS.has(row.commandName)
      ? { issuerUuid: row.executorUuid, source: PunishmentSource.COMMAND, createdAt: window }
      : REVOKE_COMMANDS.has(row.commandName)
        ? { revokedByUuid: row.executorUuid, revokedAt: window }
        : null;
    if (!where) return null;
    const punishment = await this.prisma.punishment.findFirst({ where, orderBy: { createdAt: 'asc' }, select: { id: true, type: true, reason: true, target: { select: { uuid: true, username: true } } } });
    return punishment;
  }

  /** Filter choices and whether logging is on at all (so the pages can explain an empty list). */
  async filterOptions() {
    const [settings, groups, servers] = await Promise.all([
      this.getSettings(),
      this.prisma.serverGroup.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      this.prisma.server.findMany({ distinct: ['name'], select: { name: true, type: true }, orderBy: { name: 'asc' }, take: 500 }),
    ]);
    return {
      groups,
      servers,
      chat: { enabled: settings.chat.enabled, live: settings.chat.enabled && settings.chat.liveEnabled, retentionDays: settings.chat.retentionDays },
      commands: { enabled: settings.commands.enabled, retentionDays: settings.commands.retentionDays },
    };
  }

  /** Newest first, in batches, at most EXPORT_LIMIT entries. */
  async *exportRows(kind: 'chat' | 'commands', filter: ChatFilter | CommandFilter) {
    let cursor: Cursor | undefined;
    for (let count = 0; count < EXPORT_LIMIT; ) {
      const args = { orderBy: [{ at: 'desc' as const }, { id: 'desc' as const }], take: Math.min(EXPORT_BATCH, EXPORT_LIMIT - count) };
      const rows: (ChatLog | CommandLog)[] =
        kind === 'chat'
          ? await this.prisma.chatLog.findMany({ where: { AND: [chatWhere(filter as ChatFilter), before(cursor)] }, ...args })
          : await this.prisma.commandLog.findMany({ where: { AND: [commandWhere(filter as CommandFilter), before(cursor)] }, ...args });
      if (!rows.length) return;
      yield rows;
      count += rows.length;
      const last = rows[rows.length - 1];
      cursor = { at: last.at, id: last.id };
    }
  }

  // ── Access audit ─────────────────────────────────────────────

  /**
   * Records who looked at which logs. Repeated requests of the same view (paging,
   * live refresh) within 15 minutes are one entry. Search texts are not copied
   * into the audit log.
   */
  async auditAccess(user: AuthenticatedUser, action: string, filter: Record<string, unknown>, ipAddress: string | null, always = false): Promise<void> {
    const { q, cursor: _cursor, limit: _limit, from, to, ...rest } = filter;
    const scope = { ...rest, ...(q ? { search: true } : {}) };
    if (!always) {
      const key = `mnm:log-access:${user.id}:${sha256Hex(JSON.stringify([action, scope]))}`;
      const first = await this.redis.client.set(key, '1', 'EX', ACCESS_AUDIT_SECONDS, 'NX').catch(() => 'OK');
      if (first !== 'OK') return;
    }
    const metadata = JSON.parse(JSON.stringify({ ...scope, from, to })) as Prisma.InputJsonObject;
    const player = typeof filter.player === 'string' ? filter.player : undefined;
    await this.audit.record({ actor: userActor(user), action, ...(player ? { targetType: 'player', targetId: player.slice(0, 64) } : {}), metadata, ipAddress });
  }

  // ── Retention, deletion, anonymisation ───────────────────────

  async cleanup(now = new Date()): Promise<{ chat: number; commands: number }> {
    const settings = await this.getSettings();
    const cutoff = (days: number) => new Date(now.getTime() - days * 86_400_000);
    return {
      chat: await this.deleteBatches('chat_logs', Prisma.sql`\`at\` < ${cutoff(settings.chat.retentionDays)}`),
      commands: await this.deleteBatches('command_logs', Prisma.sql`\`at\` < ${cutoff(settings.commands.retentionDays)}`),
    };
  }

  async erase(input: { kinds: ('chat' | 'commands')[]; mode: 'DELETE' | 'ANONYMIZE'; playerUuid?: string; before?: Date }, actor: AuthenticatedUser, ipAddress: string | null) {
    const result = { chat: 0, commands: 0 };
    for (const kind of new Set(input.kinds)) {
      const uuidColumn = Prisma.raw(kind === 'chat' ? 'player_uuid' : 'executor_uuid');
      const conditions = [Prisma.sql`1 = 1`];
      if (input.playerUuid) conditions.push(Prisma.sql`${uuidColumn} = ${input.playerUuid}`);
      if (input.before) conditions.push(Prisma.sql`\`at\` < ${input.before}`);
      const where = Prisma.join(conditions, ' AND ');
      if (input.mode === 'DELETE') result[kind] = await this.deleteBatches(kind === 'chat' ? 'chat_logs' : 'command_logs', where);
      else {
        result[kind] =
          kind === 'chat'
            ? await this.prisma.$executeRaw`UPDATE chat_logs SET player_uuid = NULL, username = NULL WHERE ${where} AND (player_uuid IS NOT NULL OR username IS NOT NULL)`
            : await this.prisma.$executeRaw`UPDATE command_logs SET executor_uuid = NULL, executor_name = NULL WHERE ${where} AND executor_type = 'PLAYER' AND (executor_uuid IS NOT NULL OR executor_name IS NOT NULL)`;
      }
    }
    await this.audit.record({
      actor: userActor(actor),
      action: input.mode === 'DELETE' ? 'monitoring.logs_deleted' : 'monitoring.logs_anonymized',
      ...(input.playerUuid ? { targetType: 'player', targetId: input.playerUuid } : {}),
      metadata: { kinds: input.kinds, before: input.before?.toISOString() ?? null, ...result },
      ipAddress,
    });
    return result;
  }

  /** Small transactions: a large clean-up never blocks new log entries for long. */
  private async deleteBatches(table: 'chat_logs' | 'command_logs', where: Prisma.Sql): Promise<number> {
    let total = 0;
    for (;;) {
      const count = await this.prisma.$executeRaw`DELETE FROM ${Prisma.raw(table)} WHERE ${where} LIMIT ${Prisma.raw(String(DELETE_BATCH))}`;
      total += count;
      if (count < DELETE_BATCH) return total;
    }
  }
}

export function serializeChat(r: ChatLog) {
  return {
    id: r.id.toString(),
    playerUuid: r.playerUuid,
    username: r.username,
    message: r.message,
    originalMessage: r.originalMessage,
    status: r.status,
    channel: r.channel,
    scope: r.scope,
    source: r.source,
    server: r.serverName,
    group: r.groupName,
    instanceId: r.instanceId,
    at: r.at.toISOString(),
  };
}

export function serializeCommand(r: CommandLog) {
  return {
    id: r.id.toString(),
    executorUuid: r.executorUuid,
    executorName: r.executorName,
    executorType: r.executorType,
    command: r.commandName,
    arguments: r.arguments,
    redacted: r.redacted,
    source: r.source,
    status: r.status,
    server: r.serverName,
    group: r.groupName,
    instanceId: r.instanceId,
    at: r.at.toISOString(),
    receivedAt: r.receivedAt.toISOString(),
  };
}
