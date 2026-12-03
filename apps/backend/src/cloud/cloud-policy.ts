import { BlockList, isIP } from 'node:net';
import { CLOUD_PROVIDERS, INSTANCE_NAME_PATTERN, INVENTORY_POLICIES, STATISTICS_SCOPES } from '@mnm/shared-types';
import { z } from 'zod';
import { sha256Hex } from '../common/crypto';

/** Settings of a group that the lifecycle rules depend on. */
export interface GroupTimings {
  heartbeatIntervalSeconds: number;
  offlineTimeoutSeconds: number;
}

/** An instance counts as alive while its last sign of life is younger than this. */
export function staleAfterMs(group: GroupTimings): number {
  return Math.max(group.heartbeatIntervalSeconds * 3, 30) * 1000;
}

export function offlineAfterMs(group: GroupTimings): number {
  return Math.max(group.offlineTimeoutSeconds, staleAfterMs(group) / 1000) * 1000;
}

interface InstanceTimes {
  lastHeartbeatAt: Date | null;
  startedAt: Date | null;
  createdAt: Date;
}

/** Last sign of life: the last heartbeat, otherwise the registration. */
export function lastSeen(instance: InstanceTimes): Date {
  return instance.lastHeartbeatAt ?? instance.startedAt ?? instance.createdAt;
}

/** Whether a live instance still answers – then nobody may take over its identity. */
export function isFresh(instance: InstanceTimes, group: GroupTimings, now: Date): boolean {
  return now.getTime() - lastSeen(instance).getTime() < staleAfterMs(group);
}

/**
 * Lifecycle an active instance should be in at `now` (the monitor applies it).
 * An instance that never sent a heartbeat stays STARTING until the timeout.
 */
export function expectedLifecycle(instance: InstanceTimes & { lifecycle: string | null }, group: GroupTimings, now: Date): 'STARTING' | 'ONLINE' | 'STALE' | 'STOPPING' | 'TIMED_OUT' {
  const silentFor = now.getTime() - lastSeen(instance).getTime();
  if (silentFor >= offlineAfterMs(group)) return 'TIMED_OUT';
  if (instance.lifecycle === 'STOPPING') return 'STOPPING';
  if (!instance.lastHeartbeatAt) return 'STARTING';
  return silentFor >= staleAfterMs(group) ? 'STALE' : 'ONLINE';
}

export interface ExistingInstance extends InstanceTimes {
  id: string;
  dynamic: boolean;
  groupId: string | null;
  instanceId: string | null;
  processId: string | null;
  lifecycle: string | null;
}

export type ConflictDecision =
  | { action: 'NONE' }
  /** Same process retried its registration (e.g. the response was lost): re-issue credentials. */
  | { action: 'RETRY'; serverId: string }
  /** The previous process of this identity is gone: end it and register the new one. */
  | { action: 'REPLACE'; serverId: string }
  | { action: 'REJECT'; code: 'DUPLICATE_INSTANCE' | 'NAME_COLLISION' | 'INSTANCE_ENDED' | 'INSTANCE_STOPPED'; message: string };

/**
 * Decides how a registration relates to an existing server that shares its
 * process id, runtime instance id or name. Never trusts the client-supplied
 * name alone: a live server keeps its identity until it stops answering.
 */
export function resolveConflict(
  existing: ExistingInstance,
  incoming: { groupId: string; instanceId: string; processId: string },
  group: GroupTimings,
  now: Date,
): ConflictDecision {
  if (existing.dynamic && existing.processId === incoming.processId) {
    if (existing.groupId !== incoming.groupId) return { action: 'REJECT', code: 'DUPLICATE_INSTANCE', message: 'This process is registered in another group' };
    // Stopped (shut down or revoked by an administrator): this process must not come back.
    if (existing.lifecycle === 'STOPPED') return { action: 'REJECT', code: 'INSTANCE_STOPPED', message: 'This instance was stopped or revoked; restart the server to register again' };
    // Timed out or replaced while the process kept running (e.g. a network outage): it may
    // register again, but only as a new instance with a new process id.
    if (existing.lifecycle === 'TIMED_OUT' || existing.lifecycle === 'REPLACED') {
      return { action: 'REJECT', code: 'INSTANCE_ENDED', message: 'This instance timed out or was replaced; register as a new instance' };
    }
    return { action: 'RETRY', serverId: existing.id };
  }
  if (!existing.dynamic) return { action: 'REJECT', code: 'NAME_COLLISION', message: 'A static server is registered under this name' };
  if (existing.groupId !== incoming.groupId) return { action: 'REJECT', code: 'NAME_COLLISION', message: 'An instance of another group uses this name' };
  if (isFresh(existing, group, now)) {
    const sameId = existing.instanceId === incoming.instanceId;
    return {
      action: 'REJECT',
      code: sameId ? 'DUPLICATE_INSTANCE' : 'NAME_COLLISION',
      message: sameId ? 'Another running process uses this instance id' : 'A running instance of this group already uses this name',
    };
  }
  return { action: 'REPLACE', serverId: existing.id };
}

/**
 * Statistics scope of a server. Instances with temporary worlds report values
 * that start at zero, so each instance gets its own scope (values add up).
 * Instances whose world survives restarts report cumulative values and need a
 * stable scope per name – otherwise a restart would count everything twice.
 */
export function statisticsScopeFor(server: { id: string; dynamic: boolean; name: string; groupId: string | null }, scope: string | null): string | null {
  if (!server.dynamic || !server.groupId) return server.id;
  if (scope === 'DISABLED') return null;
  if (scope === 'INSTANCE_NAME') return `n:${sha256Hex(`${server.groupId}/${server.name.toLowerCase()}`).slice(0, 30)}`;
  return server.id;
}

/** Inventory policy of a server; static servers without a group keep full editing. */
export function inventoryPolicyOf(group: { inventoryPolicy: string } | null | undefined): (typeof INVENTORY_POLICIES)[number] {
  const policy = group?.inventoryPolicy;
  return (INVENTORY_POLICIES as readonly string[]).includes(policy ?? '') ? (policy as (typeof INVENTORY_POLICIES)[number]) : 'EDIT';
}

/** Parses "10.0.0.0/8, 2001:db8::/32, 192.168.1.5". Returns null for an empty list (= any address). */
export function parseNetworks(raw: string | null | undefined): BlockList | null {
  const entries = (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!entries.length) return null;
  const list = new BlockList();
  for (const entry of entries) {
    const [address, prefixRaw] = entry.split('/');
    const family = isIP(address);
    if (!family) throw new Error(`"${entry}" is not an IP address or CIDR range`);
    const type = family === 6 ? 'ipv6' : 'ipv4';
    if (prefixRaw === undefined) {
      list.addAddress(address, type);
      continue;
    }
    const prefix = Number(prefixRaw);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > (family === 6 ? 128 : 32)) throw new Error(`"${entry}" has an invalid prefix length`);
    list.addSubnet(address, prefix, type);
  }
  return list;
}

/** Whether `ip` may register; IPv4-mapped IPv6 addresses (::ffff:10.0.0.1) are checked as IPv4. */
export function ipAllowed(ip: string | null, networks: BlockList | null): boolean {
  if (!networks) return true;
  if (!ip) return false;
  const mapped = ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
  const family = isIP(mapped);
  if (!family) return false;
  return networks.check(mapped, family === 6 ? 'ipv6' : 'ipv4');
}

const nameSchema = z.string().trim().regex(INSTANCE_NAME_PATTERN, 'Letters, digits, "_", "." and "-" only (1–64 characters)');

export const groupInputSchema = z
  .object({
    name: nameSchema,
    description: z.string().trim().max(255).nullish(),
    serverType: z.enum(['PAPER', 'VELOCITY']).default('PAPER'),
    provider: z.enum(CLOUD_PROVIDERS).default('GENERIC'),
    templateName: z.string().trim().min(1).max(128).nullish(),
    enabled: z.boolean().default(true),
    maxInstances: z.number().int().min(1).max(1000).default(20),
    inventoryPolicy: z.enum(INVENTORY_POLICIES).default('EDIT'),
    statisticsScope: z.enum(STATISTICS_SCOPES).default('INSTANCE'),
    heartbeatIntervalSeconds: z.number().int().min(5).max(300).default(15),
    offlineTimeoutSeconds: z.number().int().min(30).max(3600).default(90),
    credentialTtlMinutes: z.number().int().min(10).max(24 * 60).default(60),
    retentionDays: z.number().int().min(1).max(365).default(14),
    allowedNetworks: z
      .string()
      .trim()
      .max(512)
      .nullish()
      .refine((v) => {
        try {
          parseNetworks(v);
          return true;
        } catch {
          return false;
        }
      }, 'Use comma-separated IP addresses or CIDR ranges'),
    debug: z.boolean().default(false),
  })
  .strict();
export type GroupInput = z.infer<typeof groupInputSchema>;
export const groupUpdateSchema = groupInputSchema.partial().strict();

/** Registration body of a dynamic instance (signed with the enrollment key). */
export const instanceRegistrationSchema = z
  .object({
    /** Informational: must match the key's group when given (the key decides). */
    group: nameSchema.optional(),
    name: nameSchema,
    instanceId: z.string().trim().regex(/^[A-Za-z0-9_.:-]{1,64}$/),
    processId: z.string().uuid(),
    serverType: z.enum(['PAPER', 'VELOCITY']),
    provider: z.enum(CLOUD_PROVIDERS).default('GENERIC'),
    templateName: z.string().trim().max(128).nullish(),
    pluginVersion: z.string().trim().min(1).max(32),
    platformVersion: z.string().trim().max(128).optional(),
    minecraftVersion: z.string().trim().max(32).optional(),
    software: z.string().trim().max(64).optional(),
    softwareVersion: z.string().trim().max(128).optional(),
    regionThreading: z.boolean().optional(),
  })
  .strict();
export type InstanceRegistration = z.infer<typeof instanceRegistrationSchema>;
