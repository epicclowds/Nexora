import { describe, expect, it } from 'vitest';
import type { ChatLogEntry, LoggingSettings } from './api';
import { loggingWarnings, logQuery, mergeLive, newestId, parseCommandList } from './logs';

const entry = (id: number) => ({ id: String(id), message: `m${id}` }) as ChatLogEntry;
const settings = (over: { chat?: object; commands?: object } = {}): LoggingSettings => ({
  chat: { enabled: false, groupIds: null, recordCancelled: false, liveEnabled: false, maxMessageLength: 256, retentionDays: 30, ...over.chat },
  commands: { enabled: false, groupIds: null, recordAllowed: true, recordDenied: true, argumentPolicy: 'APPROVED_ONLY', fullArgumentCommands: ['ban'], sensitiveCommands: ['bank'], excludedCommands: [], retentionDays: 30, ...over.commands },
});

describe('log filters', () => {
  it('builds server-side queries', () => {
    const now = Date.parse('2026-12-23T12:00:00Z');
    expect(logQuery({ player: ' Steve ', server: '' }, 'h24', '', '', now).toString()).toBe('player=Steve&from=2026-12-22T12%3A00%3A00.000Z');
    expect(logQuery({}, 'all', 'x', 'y').toString()).toBe('');
    expect(logQuery({}, 'custom', 'invalid', '2026-12-23T12:00:00Z').toString()).toBe('to=2026-12-23T12%3A00%3A00.000Z');
  });
});

describe('live chat buffer', () => {
  it('drops duplicates, sorts by id and stays bounded', () => {
    const merged = mergeLive([entry(9), entry(2)], [entry(10), entry(9), entry(3)]);
    expect(merged.map((e) => e.id)).toEqual(['10', '9', '3', '2']);
    expect(newestId(merged)).toBe('10');
    expect(mergeLive(merged, [entry(11)], 2).map((e) => e.id)).toEqual(['11', '10']);
    expect(mergeLive(merged, [entry(9)])).toBe(merged);
  });
});

describe('logging warnings', () => {
  it('asks only when more is recorded', () => {
    expect(loggingWarnings(settings(), settings())).toEqual([]);
    expect(loggingWarnings(settings(), settings({ chat: { enabled: true, liveEnabled: true, recordCancelled: true, retentionDays: 90 }, commands: { enabled: true, fullArgumentCommands: ['ban', 'pay'] } }))).toEqual(['chat', 'live', 'cancelled', 'commands', 'arguments', 'retention']);
    expect(loggingWarnings(settings({ chat: { enabled: true, groupIds: ['a'] } }), settings({ chat: { enabled: true, groupIds: ['a', 'b'] } }))).toEqual(['chat']);
    expect(loggingWarnings(settings(), settings({ commands: { sensitiveCommands: [] } }))).toEqual(['arguments']);
    expect(loggingWarnings(settings({ chat: { enabled: true } }), settings())).toEqual([]);
  });

  it('parses command lists', () => {
    expect(parseCommandList('ban, /Kick\n ban')).toEqual(['ban', 'kick']);
  });
});
