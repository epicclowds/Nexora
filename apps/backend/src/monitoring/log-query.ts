import { CHAT_LOG_STATUSES, COMMAND_LOG_STATUSES, COMMAND_SOURCES, EXECUTOR_TYPES, normalizeCommandName, UNGROUPED } from '@mnm/shared-types';
import { z } from 'zod';
import type { Prisma } from '../generated/prisma/client';

const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => v || undefined);

/** Position in the newest-first list: "<epoch millis>_<id>". */
export const cursorSchema = z
  .string()
  .regex(/^\d{1,15}_\d{1,20}$/, 'Invalid cursor')
  .transform((v) => {
    const [at, id] = v.split('_');
    return { at: new Date(Number(at)), id: BigInt(id) };
  });
export type Cursor = z.infer<typeof cursorSchema>;

export function cursorOf(row: { at: Date; id: bigint }): string {
  return `${row.at.getTime()}_${row.id}`;
}

const common = {
  /** Player name (prefix) or UUID. */
  player: text(64),
  server: text(64),
  /** Group id or "ungrouped". */
  group: text(32),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  q: text(100),
};
const paging = { cursor: cursorSchema.optional(), limit: z.coerce.number().int().min(1).max(100).default(50) };

export const chatFilterSchema = z.object({ ...common, status: z.enum(CHAT_LOG_STATUSES).optional() });
export const chatQuerySchema = chatFilterSchema.extend(paging);
export type ChatFilter = Partial<z.infer<typeof chatFilterSchema>>;

export const commandFilterSchema = z.object({
  ...common,
  command: text(65),
  source: z.enum(COMMAND_SOURCES).optional(),
  executorType: z.enum(EXECUTOR_TYPES).optional(),
  status: z.enum(COMMAND_LOG_STATUSES).optional(),
});
export const commandQuerySchema = commandFilterSchema.extend(paging);
export type CommandFilter = Partial<z.infer<typeof commandFilterSchema>>;

export const exportFormatSchema = { format: z.enum(['csv', 'json']).default('csv') };

/** LIKE wildcards in user input match literally (Prisma binds the value but does not escape % and _). */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

export function dashedUuid(value: string): string | null {
  if (!UUID.test(value)) return null;
  const hex = value.replace(/-/g, '').toLowerCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function shared(filter: ChatFilter | CommandFilter) {
  return {
    ...(filter.from || filter.to ? { at: { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lte: filter.to } : {}) } } : {}),
    ...(filter.server ? { serverName: filter.server } : {}),
    ...(filter.group ? { groupId: filter.group === UNGROUPED ? null : filter.group } : {}),
  };
}

export function chatWhere(filter: ChatFilter): Prisma.ChatLogWhereInput {
  const uuid = filter.player ? dashedUuid(filter.player) : null;
  return {
    ...shared(filter),
    ...(uuid ? { playerUuid: uuid } : filter.player ? { username: { startsWith: escapeLike(filter.player) } } : {}),
    ...(filter.status ? { status: filter.status } : {}),
    ...(filter.q ? { OR: [{ message: { contains: escapeLike(filter.q) } }, { originalMessage: { contains: escapeLike(filter.q) } }] } : {}),
  };
}

export function commandWhere(filter: CommandFilter): Prisma.CommandLogWhereInput {
  const uuid = filter.player ? dashedUuid(filter.player) : null;
  const command = filter.command ? normalizeCommandName(filter.command) : '';
  return {
    ...shared(filter),
    ...(uuid ? { executorUuid: uuid } : filter.player ? { executorName: { startsWith: escapeLike(filter.player) } } : {}),
    ...(command ? { commandName: { startsWith: escapeLike(command) } } : {}),
    ...(filter.source ? { source: filter.source } : {}),
    ...(filter.executorType ? { executorType: filter.executorType } : {}),
    ...(filter.status ? { status: filter.status } : {}),
    // Redacted arguments were never stored, so searching cannot reveal them.
    ...(filter.q ? { OR: [{ commandName: { contains: escapeLike(filter.q.replace(/^\//, '').toLowerCase()) } }, { arguments: { contains: escapeLike(filter.q) } }] } : {}),
  };
}

export function before(cursor: Cursor | undefined) {
  return cursor ? { OR: [{ at: { lt: cursor.at } }, { at: cursor.at, id: { lt: cursor.id } }] } : {};
}

/** One CSV cell. Cells that a spreadsheet would run as a formula are prefixed with an apostrophe. */
export function csvCell(value: string | number | boolean | null | undefined): string {
  let out = value === null || value === undefined ? '' : String(value);
  if (/^[\s]*[=+\-@\t\r]/.test(out)) out = `'${out}`;
  return /[",\r\n]/.test(out) ? `"${out.replace(/"/g, '""')}"` : out;
}
