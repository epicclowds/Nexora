import { normalizeServerSoftware, parseEnrollmentKey, summarizeGroup, type InstanceMetrics } from '@mnm/shared-types';
import { describe, expect, it } from 'vitest';
import {
  expectedLifecycle,
  groupInputSchema,
  instanceRegistrationSchema,
  inventoryPolicyOf,
  ipAllowed,
  parseNetworks,
  resolveConflict,
  statisticsScopeFor,
  type ExistingInstance,
} from '../src/cloud/cloud-policy';

const now = new Date('2026-12-10T12:00:00Z');
const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000);
const timings = { heartbeatIntervalSeconds: 15, offlineTimeoutSeconds: 90 };

function instance(over: Partial<ExistingInstance> = {}): ExistingInstance {
  return { id: 'srv-1', dynamic: true, groupId: 'lobby', instanceId: 'svc-1', processId: 'p-1', lifecycle: 'ONLINE', lastHeartbeatAt: ago(5), startedAt: ago(600), createdAt: ago(600), ...over };
}
const incoming = { groupId: 'lobby', instanceId: 'svc-1', processId: 'p-2' };

describe('dynamic instance identity', () => {
  it('re-issues credentials when the same process retries its registration', () => {
    expect(resolveConflict(instance(), { ...incoming, processId: 'p-1' }, timings, now)).toEqual({ action: 'RETRY', serverId: 'srv-1' });
  });

  it('never revives an ended process (stopped, timed out or revoked)', () => {
    // Stopped or revoked: the plugin gives up until the server restarts.
    expect(resolveConflict(instance({ lifecycle: 'STOPPED' }), { ...incoming, processId: 'p-1' }, timings, now)).toMatchObject({ action: 'REJECT', code: 'INSTANCE_STOPPED' });
    // Timed out during an outage: the plugin registers again with a new process id (a new instance).
    for (const lifecycle of ['TIMED_OUT', 'REPLACED']) {
      expect(resolveConflict(instance({ lifecycle }), { ...incoming, processId: 'p-1' }, timings, now)).toMatchObject({ action: 'REJECT', code: 'INSTANCE_ENDED' });
    }
  });

  it('rejects a second running process with the same runtime id or name', () => {
    expect(resolveConflict(instance(), incoming, timings, now)).toMatchObject({ action: 'REJECT', code: 'DUPLICATE_INSTANCE' });
    expect(resolveConflict(instance(), { ...incoming, instanceId: 'svc-9' }, timings, now)).toMatchObject({ action: 'REJECT', code: 'NAME_COLLISION' });
  });

  it('replaces a restarted instance once the old process stopped answering', () => {
    // Lobby-1 crashed: last heartbeat 60 s ago (> 3 × 15 s) → the new process takes over.
    expect(resolveConflict(instance({ lastHeartbeatAt: ago(60) }), incoming, timings, now)).toEqual({ action: 'REPLACE', serverId: 'srv-1' });
    // Registered but never sent a heartbeat: alive while the registration is recent.
    expect(resolveConflict(instance({ lastHeartbeatAt: null, startedAt: ago(10) }), incoming, timings, now)).toMatchObject({ action: 'REJECT' });
  });

  it('never lets a dynamic instance take a static server name or a name of another group', () => {
    expect(resolveConflict(instance({ dynamic: false, processId: null, instanceId: null, lastHeartbeatAt: ago(3600) }), incoming, timings, now)).toMatchObject({ code: 'NAME_COLLISION' });
    expect(resolveConflict(instance({ groupId: 'bedwars', lastHeartbeatAt: ago(3600) }), incoming, timings, now)).toMatchObject({ code: 'NAME_COLLISION' });
  });
});

describe('instance lifecycle', () => {
  it('moves from ONLINE to STALE to TIMED_OUT without heartbeats', () => {
    expect(expectedLifecycle(instance({ lastHeartbeatAt: ago(10) }), timings, now)).toBe('ONLINE');
    expect(expectedLifecycle(instance({ lastHeartbeatAt: ago(50) }), timings, now)).toBe('STALE');
    expect(expectedLifecycle(instance({ lastHeartbeatAt: ago(91) }), timings, now)).toBe('TIMED_OUT');
  });

  it('keeps a starting instance STARTING until the timeout and respects STOPPING', () => {
    expect(expectedLifecycle(instance({ lifecycle: 'STARTING', lastHeartbeatAt: null, startedAt: ago(60) }), timings, now)).toBe('STARTING');
    expect(expectedLifecycle(instance({ lifecycle: 'STARTING', lastHeartbeatAt: null, startedAt: ago(120) }), timings, now)).toBe('TIMED_OUT');
    expect(expectedLifecycle(instance({ lifecycle: 'STOPPING', lastHeartbeatAt: ago(50) }), timings, now)).toBe('STOPPING');
  });

  it('never times out faster than three missed heartbeats', () => {
    // A 60 s heartbeat with a 30 s timeout would flap: the stale threshold (180 s) wins.
    expect(expectedLifecycle(instance({ lastHeartbeatAt: ago(100) }), { heartbeatIntervalSeconds: 60, offlineTimeoutSeconds: 30 }, now)).toBe('ONLINE');
  });
});

describe('group policies', () => {
  it('scopes statistics per instance for temporary worlds and per name for persistent ones', () => {
    const lobby1 = { id: 'srv-1', dynamic: true, name: 'Lobby-1', groupId: 'g1' };
    expect(statisticsScopeFor(lobby1, 'INSTANCE')).toBe('srv-1');
    const byName = statisticsScopeFor(lobby1, 'INSTANCE_NAME')!;
    // A restarted Lobby-1 (new server row) reports into the same scope – no double counting.
    expect(statisticsScopeFor({ ...lobby1, id: 'srv-2' }, 'INSTANCE_NAME')).toBe(byName);
    expect(statisticsScopeFor({ ...lobby1, name: 'Lobby-2' }, 'INSTANCE_NAME')).not.toBe(byName);
    expect(byName.length).toBeLessThanOrEqual(32);
    expect(statisticsScopeFor(lobby1, 'DISABLED')).toBeNull();
    // Static servers keep their existing scope regardless of the group.
    expect(statisticsScopeFor({ ...lobby1, dynamic: false }, 'DISABLED')).toBe('srv-1');
  });

  it('defaults inventories of servers outside a group to editable', () => {
    expect(inventoryPolicyOf(null)).toBe('EDIT');
    expect(inventoryPolicyOf({ inventoryPolicy: 'EXTERNAL' })).toBe('EXTERNAL');
    expect(inventoryPolicyOf({ inventoryPolicy: 'bogus' })).toBe('EDIT');
  });

  it('restricts registrations to allowed networks', () => {
    const networks = parseNetworks('10.0.0.0/8, 192.168.1.5, 2001:db8::/32');
    expect(ipAllowed('10.1.2.3', networks)).toBe(true);
    expect(ipAllowed('::ffff:10.1.2.3', networks)).toBe(true);
    expect(ipAllowed('192.168.1.5', networks)).toBe(true);
    expect(ipAllowed('192.168.1.6', networks)).toBe(false);
    expect(ipAllowed('2001:db8::1', networks)).toBe(true);
    expect(ipAllowed(null, networks)).toBe(false);
    expect(ipAllowed('203.0.113.9', parseNetworks(''))).toBe(true);
    expect(() => parseNetworks('10.0.0.0/33')).toThrow();
    expect(groupInputSchema.safeParse({ name: 'Lobby', allowedNetworks: 'not-an-ip' }).success).toBe(false);
  });

  it('validates registrations strictly', () => {
    const base = { name: 'Lobby-1', instanceId: 'svc-1', processId: '7d1f3a3e-8a4b-4c55-9d2e-0f6a5c1b2a33', serverType: 'PAPER', pluginVersion: '1.5.0' };
    expect(instanceRegistrationSchema.safeParse(base).success).toBe(true);
    expect(instanceRegistrationSchema.safeParse({ ...base, name: 'Lobby 1' }).success).toBe(false);
    expect(instanceRegistrationSchema.safeParse({ ...base, processId: 'x' }).success).toBe(false);
    expect(instanceRegistrationSchema.safeParse({ ...base, admin: true }).success).toBe(false);
  });
});

describe('shared cloud helpers', () => {
  it('detects Canvas, Folia and Paper only from the reported brand', () => {
    expect(normalizeServerSoftware('Canvas')).toBe('CANVAS');
    expect(normalizeServerSoftware('Folia')).toBe('FOLIA');
    expect(normalizeServerSoftware('Paper')).toBe('PAPER');
    expect(normalizeServerSoftware('Purpur')).toBe('PURPUR');
    expect(normalizeServerSoftware('SomeFork')).toBe('OTHER');
    expect(normalizeServerSoftware('')).toBe('UNKNOWN');
  });

  it('parses enrollment keys', () => {
    expect(parseEnrollmentKey('nxe_abc.' + 'x'.repeat(43))).toEqual({ keyId: 'nxe_abc', secret: 'x'.repeat(43) });
    expect(parseEnrollmentKey('mnm_reg_abc.' + 'x'.repeat(43))).toBeNull();
    expect(parseEnrollmentKey('nxe_abc.short')).toBeNull();
  });

  it('aggregates groups without averaging tick metrics', () => {
    const i = (over: Partial<InstanceMetrics>): InstanceMetrics => ({ lifecycle: 'ONLINE', status: 'ONLINE', onlinePlayers: 0, maxPlayers: 50, tps: 20, mspt: 5, memoryUsedBytes: '100', memoryMaxBytes: '1000', software: 'PAPER', ...over });
    const summary = summarizeGroup([i({ onlinePlayers: 35, tps: 19.2 }), i({ onlinePlayers: 28, mspt: 41 }), i({ lifecycle: 'STALE', status: 'OFFLINE', onlinePlayers: 31 })]);
    expect(summary).toMatchObject({ running: 2, stale: 1, players: 63, capacity: 100, lowestTps: 19.2, highestMspt: 41, memoryUsedBytes: '200', health: 'DEGRADED' });
    expect(summarizeGroup([])).toMatchObject({ running: 0, health: 'EMPTY', lowestTps: null });
    // Folia/Canvas report no server-wide TPS: nothing is invented.
    expect(summarizeGroup([i({ tps: null, mspt: null, software: 'FOLIA' })])).toMatchObject({ lowestTps: null, highestMspt: null, software: ['FOLIA'] });
  });
});
