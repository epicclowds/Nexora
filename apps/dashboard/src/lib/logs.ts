import type { ChatLogEntry, LoggingSettings } from './api';

export const PERIODS = ['h24', 'd7', 'd30', 'all', 'custom'] as const;
export type Period = (typeof PERIODS)[number];

const PERIOD_MS: Partial<Record<Period, number>> = { h24: 86_400_000, d7: 7 * 86_400_000, d30: 30 * 86_400_000 };

/** Filter values → query string; empty values are left out. Custom dates are local datetime-input values. */
export function logQuery(filters: Record<string, string>, period: Period, from: string, to: string, now = Date.now()): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value.trim()) params.set(key, value.trim());
  const span = PERIOD_MS[period];
  if (span) params.set('from', new Date(now - span).toISOString());
  if (period === 'custom') {
    if (from && !Number.isNaN(Date.parse(from))) params.set('from', new Date(from).toISOString());
    if (to && !Number.isNaN(Date.parse(to))) params.set('to', new Date(to).toISOString());
  }
  return params;
}

export const LIVE_BUFFER = 300;

/** Adds new messages (newest first), drops duplicates and keeps at most `limit` in memory. */
export function mergeLive(current: ChatLogEntry[], incoming: ChatLogEntry[], limit = LIVE_BUFFER): ChatLogEntry[] {
  const known = new Set(current.map((e) => e.id));
  const fresh = incoming.filter((e) => !known.has(e.id));
  if (!fresh.length) return current;
  return [...fresh, ...current].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? 1 : -1)).slice(0, limit);
}

/** Highest id already shown ("load what is newer"). */
export function newestId(entries: ChatLogEntry[]): string | null {
  return entries[0]?.id ?? null;
}

export type LoggingWarning = 'chat' | 'live' | 'cancelled' | 'commands' | 'arguments' | 'retention';

/** Changes that record more than before: the administrator confirms them. */
export function loggingWarnings(before: LoggingSettings, after: LoggingSettings): LoggingWarning[] {
  const out: LoggingWarning[] = [];
  const wider = (a: string[] | null, b: string[] | null) => a !== null && (b === null || b.some((g) => !a.includes(g)));
  if (after.chat.enabled && (!before.chat.enabled || wider(before.chat.groupIds, after.chat.groupIds))) out.push('chat');
  if (after.chat.liveEnabled && !before.chat.liveEnabled) out.push('live');
  if (after.chat.recordCancelled && !before.chat.recordCancelled) out.push('cancelled');
  if (after.commands.enabled && (!before.commands.enabled || wider(before.commands.groupIds, after.commands.groupIds))) out.push('commands');
  const newlyVisible =
    after.commands.fullArgumentCommands.some((c) => !before.commands.fullArgumentCommands.includes(c)) ||
    before.commands.sensitiveCommands.some((c) => !after.commands.sensitiveCommands.includes(c)) ||
    (after.commands.argumentPolicy === 'APPROVED_ONLY' && before.commands.argumentPolicy !== 'APPROVED_ONLY');
  if (newlyVisible) out.push('arguments');
  if (after.chat.retentionDays > before.chat.retentionDays || after.commands.retentionDays > before.commands.retentionDays) out.push('retention');
  return out;
}

/** "ban, /Kick" → ["ban", "kick"] */
export function parseCommandList(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).map((c) => c.replace(/^\/+/, '').toLowerCase()).filter(Boolean))];
}
