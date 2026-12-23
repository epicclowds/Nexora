import { randomUUID } from 'node:crypto';
import { DEFAULT_ROLES, hasPermission, PERMISSIONS } from '@mnm/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { chatWhere, commandWhere, csvCell, cursorOf, cursorSchema, escapeLike } from '../src/monitoring/log-query';
import { DEFAULT_LOGGING_SETTINGS, type LoggingSettings, loggingSettingsSchema, pluginLoggingPolicy, withoutRetention } from '../src/monitoring/logging-settings';
import { MonitoringService } from '../src/monitoring/monitoring.service';
import { EVENT_PERMISSION } from '../src/realtime/realtime.service';

const settings = (over: { chat?: object; commands?: object } = {}): LoggingSettings => loggingSettingsSchema.parse({ chat: { enabled: true, ...over.chat }, commands: { enabled: true, ...over.commands } });
const paper = { id: 's1', name: 'Lobby-1', type: 'PAPER', credentialId: 'c', dynamic: true, groupId: 'g1' } as never;
const proxy = { id: 's2', name: 'Proxy-1', type: 'VELOCITY', credentialId: 'c', dynamic: false, groupId: null } as never;
const uuid = '069a79f4-44e9-4726-a5be-fca90e38aaf5';
const chat = (over: object = {}) => ({ id: randomUUID(), at: Date.now(), uuid, username: 'Steve', message: 'Hello', status: 'PROCESSED', ...over });
const command = (over: object = {}) => ({ id: randomUUID(), at: Date.now(), uuid, executor: 'Steve', executorType: 'PLAYER', command: 'spawn', status: 'UNKNOWN', ...over });

function service(value: LoggingSettings) {
  const chatRows: Record<string, unknown>[] = [];
  const commandRows: Record<string, unknown>[] = [];
  const store = (rows: Record<string, unknown>[]) => ({
    createMany: vi.fn(async ({ data }: { data: Record<string, unknown>[] }) => {
      const fresh = data.filter((d) => !rows.some((r) => r.eventId === d.eventId));
      rows.push(...fresh);
      return { count: fresh.length };
    }),
  });
  const prisma = { server: { findUnique: async () => ({ instanceId: 'svc-1', group: { id: 'g1', name: 'Lobby' } }) }, chatLog: store(chatRows), commandLog: store(commandRows) };
  const publish = vi.fn();
  const instance = new MonitoringService(prisma as never, { get: async () => value } as never, {} as never, { publish } as never, {} as never);
  return { instance, chatRows, commandRows, publish };
}

describe('logging settings', () => {
  it('is off by default with 30 days retention and never "forever"', () => {
    expect(DEFAULT_LOGGING_SETTINGS.chat).toMatchObject({ enabled: false, liveEnabled: false, recordCancelled: false, retentionDays: 30 });
    expect(DEFAULT_LOGGING_SETTINGS.commands).toMatchObject({ enabled: false, argumentPolicy: 'APPROVED_ONLY', retentionDays: 30 });
    expect(loggingSettingsSchema.safeParse({ chat: { retentionDays: 0 } }).success).toBe(false);
    expect(loggingSettingsSchema.safeParse({ chat: { retentionDays: null } }).success).toBe(false);
    expect(loggingSettingsSchema.safeParse({ chat: { retentionDays: 5000 } }).success).toBe(false);
  });

  it('normalises command lists', () => {
    expect(settings({ commands: { sensitiveCommands: ['/Bank', 'bank', ' pay '] } }).commands.sensitiveCommands).toEqual(['bank', 'pay']);
    expect(loggingSettingsSchema.safeParse({ commands: { sensitiveCommands: ['two words'] } }).success).toBe(false);
  });

  it('sends each server only the policy of its group', () => {
    const value = settings({ chat: { groupIds: ['g1'] }, commands: { groupIds: ['ungrouped'] } });
    expect(pluginLoggingPolicy(value, 'g1')).toMatchObject({ chat: { enabled: true }, commands: { enabled: false } });
    expect(pluginLoggingPolicy(value, null)).toMatchObject({ chat: { enabled: false }, commands: { enabled: true, argumentPolicy: 'APPROVED_ONLY' } });
    expect(pluginLoggingPolicy(DEFAULT_LOGGING_SETTINGS, null).commands).not.toHaveProperty('full');
  });

  it('separates retention from the other settings', () => {
    const a = settings();
    expect(withoutRetention(a)).toBe(withoutRetention(settings({ chat: { retentionDays: 90 } })));
    expect(withoutRetention(a)).not.toBe(withoutRetention(settings({ chat: { recordCancelled: true } })));
  });
});

describe('log ingestion', () => {
  it('stores chat with server, group and instance and ignores retried batches', async () => {
    const { instance, chatRows, publish } = service(settings({ chat: { liveEnabled: true } }));
    const entry = chat({ message: 'Hi [edited]', original: 'Hi', channel: 'trade', integration: 'MyChat' });
    expect(await instance.ingest(paper, { chat: [entry], commands: [] })).toEqual({ stored: 1, rejected: 0 });
    expect(await instance.ingest(paper, { chat: [entry], commands: [] })).toEqual({ stored: 0, rejected: 0 });
    expect(chatRows).toHaveLength(1);
    expect(chatRows[0]).toMatchObject({ serverName: 'Lobby-1', groupName: 'Lobby', instanceId: 'svc-1', message: 'Hi [edited]', originalMessage: 'Hi', channel: 'trade', source: 'MyChat' });
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('drops cancelled messages unless enabled, shortens long ones and hides login attempts', async () => {
    const off = service(settings({ chat: { maxMessageLength: 32 } }));
    await off.instance.ingest(paper, { chat: [chat({ status: 'CANCELLED' }), chat({ message: 'x'.repeat(500) }), chat({ message: 'login hunter2' })], commands: [] });
    expect(off.chatRows.map((r) => r.message)).toEqual(['x'.repeat(32), 'login [REDACTED]']);
    const on = service(settings({ chat: { recordCancelled: true } }));
    await on.instance.ingest(paper, { chat: [chat({ status: 'CANCELLED' })], commands: [] });
    expect(on.chatRows[0].status).toBe('CANCELLED');
  });

  it('stores nothing when logging is off or the group is not selected', async () => {
    for (const value of [DEFAULT_LOGGING_SETTINGS, settings({ chat: { groupIds: ['other'] }, commands: { groupIds: ['other'] } })]) {
      const { instance, chatRows, commandRows } = service(value);
      expect(await instance.ingest(paper, { chat: [chat()], commands: [command()] })).toEqual({ stored: 0, rejected: 0 });
      expect([...chatRows, ...commandRows]).toEqual([]);
    }
  });

  it('redacts arguments again before storage, whatever the plugin sent', async () => {
    const { instance, commandRows } = service(settings({ commands: { excludedCommands: ['help'] } }));
    await instance.ingest(proxy, {
      chat: [chat()], // proxies never report chat
      commands: [
        command({ command: 'login', arguments: 'hunter2' }),
        command({ command: 'ban', arguments: 'ExamplePlayer 1', status: 'HANDLED' }),
        command({ command: 'unknownthing', arguments: 'secret stuff' }),
        command({ command: 'help', arguments: '2' }),
        command({ executorType: 'CONSOLE', uuid: undefined, executor: undefined, command: 'nexora', arguments: 'link ABCD' }),
      ],
    });
    expect(commandRows.map((r) => [r.commandName, r.arguments, r.redacted])).toEqual([
      ['login', '[REDACTED]', true],
      ['ban', 'ExamplePlayer 1', false],
      ['unknownthing', '[REDACTED]', true],
      ['nexora', 'link [REDACTED]', true],
    ]);
    expect(commandRows[0]).toMatchObject({ source: 'PROXY', serverName: 'Proxy-1' });
    expect(JSON.stringify(commandRows)).not.toMatch(/hunter2|secret stuff|ABCD/);
  });

  it('records allowed and denied commands according to the settings', async () => {
    const { instance, commandRows } = service(settings({ commands: { recordAllowed: false } }));
    await instance.ingest(paper, { chat: [], commands: [command(), command({ status: 'DENIED' })] });
    expect(commandRows.map((r) => r.status)).toEqual(['DENIED']);
  });

  it('rejects malformed entries without losing the rest of the batch', async () => {
    const { instance, chatRows } = service(settings());
    expect(await instance.ingest(paper, { chat: [{ id: 'nope' }, chat()], commands: [] })).toEqual({ stored: 1, rejected: 1 });
    expect(chatRows).toHaveLength(1);
  });
});

describe('log queries', () => {
  it('recognises UUIDs, prefixes and groups', () => {
    expect(chatWhere({ player: uuid.replace(/-/g, '').toUpperCase() })).toEqual({ playerUuid: uuid });
    expect(chatWhere({ player: 'Ste%' })).toEqual({ username: { startsWith: 'Ste\\%' } });
    expect(chatWhere({ group: 'ungrouped' })).toEqual({ groupId: null });
    expect(commandWhere({ command: '/Ban', executorType: 'CONSOLE', source: 'PROXY' })).toEqual({ commandName: { startsWith: 'ban' }, executorType: 'CONSOLE', source: 'PROXY' });
    expect(escapeLike('50%_\\')).toBe('50\\%\\_\\\\');
  });

  it('round-trips cursors', () => {
    const row = { at: new Date('2026-12-23T10:00:00.123Z'), id: 42n };
    expect(cursorSchema.parse(cursorOf(row))).toEqual(row);
    expect(cursorSchema.safeParse("1' OR 1=1").success).toBe(false);
  });

  it('escapes CSV cells and neutralises spreadsheet formulas', () => {
    expect(csvCell('a "b", c')).toBe('"a ""b"", c"');
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell(null)).toBe('');
  });
});

describe('log access', () => {
  it('is granted to no default role except the owner, including live events', () => {
    const all = Object.values(PERMISSIONS).filter((p) => p.startsWith('monitoring.'));
    expect(all).toHaveLength(7);
    for (const role of DEFAULT_ROLES) for (const p of all) expect(hasPermission([...role.permissions], p), `${role.key} ${p}`).toBe(role.key === 'owner');
    expect(EVENT_PERMISSION['chat.logged']).toBe('monitoring.chat.live');
  });
});
