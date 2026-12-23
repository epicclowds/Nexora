import {
  bareCommandName,
  DEFAULT_FULL_ARGUMENT_COMMANDS,
  DEFAULT_LOG_RETENTION_DAYS,
  MAX_CHAT_LENGTH,
  MAX_COMMAND_NAME,
  MAX_LOG_RETENTION_DAYS,
  MIN_CHAT_LENGTH,
  normalizeCommandName,
  UNGROUPED,
} from '@mnm/shared-types';
import { z } from 'zod';

/** Commands as typed by administrators ("/Login", "login") → "login"; duplicates removed. */
const commandList = z
  .array(z.string().trim().min(1).max(MAX_COMMAND_NAME))
  .max(300)
  .transform((list, ctx) => {
    const names = [...new Set(list.map(normalizeCommandName).filter(Boolean))].sort();
    for (const name of names) if (/\s/.test(name)) ctx.addIssue({ code: 'custom', message: `"${name}" is not a command name` });
    return names;
  });

/** null = every server; otherwise group ids and/or "ungrouped". */
const groups = z.array(z.string().min(1).max(32)).max(500).nullable();
const retention = z.number().int().min(1).max(MAX_LOG_RETENTION_DAYS);

/**
 * Settings → Monitoring. Everything is off until an administrator enables it,
 * and there is no "keep forever": logs always expire.
 */
export const loggingSettingsSchema = z
  .object({
    chat: z
      .object({
        enabled: z.boolean().default(false),
        groupIds: groups.default(null),
        recordCancelled: z.boolean().default(false),
        liveEnabled: z.boolean().default(false),
        maxMessageLength: z.number().int().min(MIN_CHAT_LENGTH).max(MAX_CHAT_LENGTH).default(256),
        retentionDays: retention.default(DEFAULT_LOG_RETENTION_DAYS),
      })
      .strict()
      .prefault({}),
    commands: z
      .object({
        enabled: z.boolean().default(false),
        groupIds: groups.default(null),
        recordAllowed: z.boolean().default(true),
        recordDenied: z.boolean().default(true),
        argumentPolicy: z.enum(['APPROVED_ONLY', 'NAME_ONLY']).default('APPROVED_ONLY'),
        fullArgumentCommands: commandList.default([...DEFAULT_FULL_ARGUMENT_COMMANDS].sort()),
        sensitiveCommands: commandList.default([]),
        /** Never logged at all, not even the name. */
        excludedCommands: commandList.default([]),
        retentionDays: retention.default(DEFAULT_LOG_RETENTION_DAYS),
      })
      .strict()
      .prefault({}),
  })
  .strict();
export type LoggingSettings = z.infer<typeof loggingSettingsSchema>;

export const DEFAULT_LOGGING_SETTINGS: LoggingSettings = loggingSettingsSchema.parse({});

export function groupEnabled(groupIds: string[] | null, groupId: string | null): boolean {
  return groupIds === null || groupIds.includes(groupId ?? UNGROUPED);
}

/** What one server should record; sent with every heartbeat response. */
export function pluginLoggingPolicy(settings: LoggingSettings, groupId: string | null) {
  const { chat, commands } = settings;
  const commandsEnabled = commands.enabled && groupEnabled(commands.groupIds, groupId);
  return {
    chat: { enabled: chat.enabled && groupEnabled(chat.groupIds, groupId), recordCancelled: chat.recordCancelled, maxLength: chat.maxMessageLength },
    commands: {
      enabled: commandsEnabled,
      recordAllowed: commands.recordAllowed,
      recordDenied: commands.recordDenied,
      argumentPolicy: commands.argumentPolicy,
      // Only sent when needed: heartbeats stay small.
      ...(commandsEnabled ? { full: commands.fullArgumentCommands, sensitive: commands.sensitiveCommands, excluded: commands.excludedCommands } : {}),
    },
  };
}

export function isExcludedCommand(settings: LoggingSettings, name: string): boolean {
  return settings.commands.excludedCommands.includes(name) || settings.commands.excludedCommands.includes(bareCommandName(name));
}

/** Everything except the retention periods (which need their own permission). */
export function withoutRetention(settings: LoggingSettings): string {
  return JSON.stringify({ chat: { ...settings.chat, retentionDays: 0 }, commands: { ...settings.commands, retentionDays: 0 } });
}
