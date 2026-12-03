/**
 * Dynamic (cloud) server instances: providers, lifecycle states, group policies,
 * server software and the group aggregation shown in the dashboard.
 */

/** Cloud systems the plugin can read instance identities from. GENERIC = NEXORA_* environment variables. */
export const CLOUD_PROVIDERS = ['GENERIC', 'CLOUDNET', 'SIMPLECLOUD'] as const;
export type CloudProvider = (typeof CLOUD_PROVIDERS)[number];

/**
 * Lifecycle of one runtime instance (one server process).
 * STALE: heartbeats are late; TIMED_OUT: no heartbeat within the group's timeout
 * and no shutdown notification; REPLACED: a new process took over the identity.
 */
export const INSTANCE_LIFECYCLE = ['STARTING', 'ONLINE', 'STALE', 'STOPPING', 'STOPPED', 'TIMED_OUT', 'REPLACED'] as const;
export type InstanceLifecycle = (typeof INSTANCE_LIFECYCLE)[number];

/** States in which an instance still holds its name and counts against the group's capacity. */
export const ACTIVE_LIFECYCLE: readonly InstanceLifecycle[] = ['STARTING', 'ONLINE', 'STALE', 'STOPPING'];
/** States after which an instance never comes back (a restart is a new instance). */
export const ENDED_LIFECYCLE: readonly InstanceLifecycle[] = ['STOPPED', 'TIMED_OUT', 'REPLACED'];

/** Entries of the instance history. CRASHED = ended without a shutdown notification. */
export const INSTANCE_EVENT_TYPES = ['STARTING', 'REGISTERED', 'ONLINE', 'STOPPING', 'STOPPED', 'CRASHED', 'TIMED_OUT', 'REPLACED', 'REJECTED'] as const;
export type InstanceEventType = (typeof INSTANCE_EVENT_TYPES)[number];

/**
 * Inventory handling per server group.
 * EDIT: snapshots and dashboard edits (revision-checked). READ_ONLY: snapshots only.
 * EXTERNAL: another plugin owns inventories (snapshots only, Nexora never writes).
 * DISABLED: no inventory data at all (e.g. temporary game inventories).
 */
export const INVENTORY_POLICIES = ['EDIT', 'READ_ONLY', 'EXTERNAL', 'DISABLED'] as const;
export type InventoryPolicy = (typeof INVENTORY_POLICIES)[number];

/**
 * Where an instance's statistics are stored.
 * INSTANCE: per runtime instance – for temporary worlds that start empty (values add up across instances).
 * INSTANCE_NAME: per group and instance name – for instances whose world (and vanilla statistics) survive restarts.
 * DISABLED: statistics from this group are ignored.
 */
export const STATISTICS_SCOPES = ['INSTANCE', 'INSTANCE_NAME', 'DISABLED'] as const;
export type StatisticsScope = (typeof STATISTICS_SCOPES)[number];

export const SERVER_SOFTWARE = ['PAPER', 'FOLIA', 'CANVAS', 'PURPUR', 'VELOCITY', 'OTHER', 'UNKNOWN'] as const;
export type ServerSoftware = (typeof SERVER_SOFTWARE)[number];

/**
 * Maps the software a server reports (Paper's brand name, e.g. "Folia") to a
 * known value. Canvas is recognised only by its own brand – never inferred from
 * Paper or Folia APIs being present.
 */
export function normalizeServerSoftware(reported: string | null | undefined): ServerSoftware {
  const value = (reported ?? '').trim().toLowerCase();
  if (!value) return 'UNKNOWN';
  if (/\bcanvas/.test(value)) return 'CANVAS';
  if (/\bfolia\b/.test(value)) return 'FOLIA';
  if (/\bpurpur\b/.test(value)) return 'PURPUR';
  if (/\bvelocity\b/.test(value)) return 'VELOCITY';
  if (/\bpaper\b/.test(value)) return 'PAPER';
  return 'OTHER';
}

/** Instance or group names: what cloud systems use (Lobby-1, bedwars_2, …). */
export const INSTANCE_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

export interface InstanceMetrics {
  lifecycle: string | null;
  status: string;
  onlinePlayers: number | null;
  maxPlayers: number | null;
  tps: number | null;
  mspt: number | null;
  memoryUsedBytes: string | null;
  memoryMaxBytes: string | null;
  software: string | null;
}

export type GroupHealth = 'HEALTHY' | 'DEGRADED' | 'DOWN' | 'EMPTY';

export interface GroupSummary {
  running: number;
  stale: number;
  players: number;
  capacity: number | null;
  memoryUsedBytes: string | null;
  memoryMaxBytes: string | null;
  /** The worst instance – a sum or average of TPS/MSPT across instances means nothing. */
  lowestTps: number | null;
  highestMspt: number | null;
  software: string[];
  health: GroupHealth;
}

/**
 * Aggregates the running instances of a group. Only additive values are summed
 * (players, memory); tick metrics are reported as the worst instance.
 */
export function summarizeGroup(instances: readonly InstanceMetrics[]): GroupSummary {
  const running = instances.filter((i) => i.status === 'ONLINE' && (i.lifecycle === null || i.lifecycle === 'ONLINE'));
  const stale = instances.filter((i) => i.lifecycle === 'STALE' || (i.lifecycle === 'ONLINE' && i.status !== 'ONLINE')).length;
  const sum = (values: (number | null)[]) => values.reduce<number>((a, v) => a + (v ?? 0), 0);
  const big = (values: (string | null)[]) => (values.every((v) => v === null) ? null : values.reduce((a, v) => a + BigInt(v ?? '0'), 0n).toString());
  const tps = running.map((i) => i.tps).filter((v): v is number => v !== null);
  const mspt = running.map((i) => i.mspt).filter((v): v is number => v !== null);
  const capacityKnown = running.length > 0 && running.every((i) => i.maxPlayers !== null);
  let health: GroupHealth = 'EMPTY';
  if (running.length > 0) health = stale > 0 ? 'DEGRADED' : 'HEALTHY';
  else if (stale > 0) health = 'DOWN';
  return {
    running: running.length,
    stale,
    players: sum(running.map((i) => i.onlinePlayers)),
    capacity: capacityKnown ? sum(running.map((i) => i.maxPlayers)) : null,
    memoryUsedBytes: running.length ? big(running.map((i) => i.memoryUsedBytes)) : null,
    memoryMaxBytes: running.length ? big(running.map((i) => i.memoryMaxBytes)) : null,
    lowestTps: tps.length ? Math.min(...tps) : null,
    highestMspt: mspt.length ? Math.max(...mspt) : null,
    software: [...new Set(running.map((i) => i.software).filter((s): s is string => Boolean(s)))].sort(),
    health,
  };
}

/** Enrollment keys are handed out as "<keyId>.<secret>"; the key id is public, the secret is not. */
export const ENROLLMENT_KEY_PREFIX = 'nxe_';
export function parseEnrollmentKey(value: string): { keyId: string; secret: string } | null {
  const trimmed = value.trim();
  const dot = trimmed.indexOf('.');
  if (dot <= 0) return null;
  const keyId = trimmed.slice(0, dot);
  const secret = trimmed.slice(dot + 1);
  if (!keyId.startsWith(ENROLLMENT_KEY_PREFIX) || keyId.length > 64 || secret.length < 32 || secret.length > 128) return null;
  return { keyId, secret };
}
