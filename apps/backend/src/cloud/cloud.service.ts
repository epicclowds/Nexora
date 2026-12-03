import { ConflictException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ACTIVE_LIFECYCLE, ENDED_LIFECYCLE, ENROLLMENT_KEY_PREFIX, type InstanceEventType, normalizeServerSoftware, summarizeGroup } from '@mnm/shared-types';
import { type AuditActor, AuditService, SYSTEM_ACTOR } from '../audit/audit.service';
import { randomToken, sha256Hex } from '../common/crypto';
import { ActorType, InventoryRevisionStatus, Prisma, type Server, type ServerGroup, ServerStatus, ServerType } from '../generated/prisma/client';
import { checkSignature, NONCE_TTL_SECONDS } from '../plugin-api/plugin-signature';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { RedisService } from '../redis/redis.service';
import { serializeServer } from '../servers/servers.service';
import {
  expectedLifecycle,
  type GroupInput,
  type InstanceRegistration,
  inventoryPolicyOf,
  ipAllowed,
  lastSeen,
  parseNetworks,
  resolveConflict,
  statisticsScopeFor,
} from './cloud-policy';

type Tx = Prisma.TransactionClient;

const INSTANCE_KEY_PREFIX = 'mnm_ikey_';
const INSTANCE_SECRET_PREFIX = 'mnm_isk_';
/** Registrations per enrollment key and minute (on top of the per-address HTTP limit). */
const REGISTRATIONS_PER_KEY_PER_MINUTE = 120;
/** Ended instances shown next to the running ones before they move to the history. */
const RECENTLY_ENDED_MS = 60 * 60_000;

export interface SignedRequest {
  method: string;
  path: string;
  headers: { keyId?: string; timestamp?: string; nonce?: string; signature?: string };
  body: Buffer;
  ip: string | null;
}

/** What a heartbeat response tells a dynamic instance about its group. */
export interface InstancePolicy {
  group: string;
  inventoryPolicy: string;
  statistics: boolean;
  heartbeatIntervalSeconds: number;
  debug: boolean;
}

/**
 * Dynamic cloud instances: template enrollment keys, automatic registration,
 * lifecycle tracking (heartbeats, shutdown, timeouts) and retention.
 *
 * Security model: an enrollment key can only register instances of its own
 * group and never calls the plugin API itself. Every registration gets its own
 * short-lived credential that expires unless used, is revoked when the
 * instance stops, and is never written to the server's disk by the plugin, so
 * a copied template cannot impersonate a running instance.
 */
@Injectable()
export class CloudService {
  private readonly logger = new Logger(CloudService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
  ) {}

  // ── Groups ────────────────────────────────────────────────────

  async listGroups() {
    const groups = await this.prisma.serverGroup.findMany({
      orderBy: { name: 'asc' },
      include: {
        servers: { where: { OR: [{ dynamic: false }, { activeName: { not: null } }] }, orderBy: { name: 'asc' } },
        enrollmentKeys: { where: { revokedAt: null }, select: { id: true } },
      },
    });
    const since = new Date(Date.now() - 24 * 3_600_000);
    const recent = await this.prisma.serverInstanceEvent.groupBy({ by: ['groupId', 'type'], where: { at: { gte: since }, groupId: { in: groups.map((g) => g.id) } }, _count: { _all: true } });
    return groups.map((g) => {
      const instances = g.servers.map(serializeServer);
      const counts = (type: InstanceEventType) => recent.find((r) => r.groupId === g.id && r.type === type)?._count._all ?? 0;
      return {
        ...serializeGroup(g),
        activeKeys: g.enrollmentKeys.length,
        summary: summarizeGroup(instances),
        instances,
        last24h: { started: counts('REGISTERED'), stopped: counts('STOPPED'), crashed: counts('CRASHED') + counts('TIMED_OUT'), rejected: counts('REJECTED') },
      };
    });
  }

  async groupDetail(id: string) {
    const group = await this.prisma.serverGroup.findUnique({
      where: { id },
      include: {
        servers: { where: { OR: [{ dynamic: false }, { activeName: { not: null } }, { stoppedAt: { gte: new Date(Date.now() - 7 * 86_400_000) } }] }, orderBy: [{ startedAt: 'desc' }, { name: 'asc' }], take: 200 },
        enrollmentKeys: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!group) throw new NotFoundException();
    const events = await this.prisma.serverInstanceEvent.findMany({ where: { groupId: id }, orderBy: { at: 'desc' }, take: 100 });
    const instances = group.servers.map(serializeServer);
    const live = group.servers.filter((s) => !s.dynamic || s.activeName !== null).map(serializeServer);
    return {
      ...serializeGroup(group),
      summary: summarizeGroup(live),
      instances,
      keys: group.enrollmentKeys.map((k) => ({
        id: k.id,
        keyId: k.keyId,
        label: k.label,
        createdAt: k.createdAt.toISOString(),
        expiresAt: k.expiresAt?.toISOString() ?? null,
        revokedAt: k.revokedAt?.toISOString() ?? null,
        lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
        registrations: k.registrations,
      })),
      events: events.map(serializeEvent),
    };
  }

  async createGroup(input: GroupInput, actor: AuditActor, ip: string | null) {
    if (await this.prisma.serverGroup.findUnique({ where: { name: input.name } })) {
      throw new ConflictException({ code: 'GROUP_NAME_TAKEN', message: 'A server group with this name already exists' });
    }
    const group = await this.prisma.$transaction(async (tx) => {
      const created = await tx.serverGroup.create({ data: groupData(input) });
      await this.audit.record({ actor, action: 'cloud.group_created', targetType: 'server_group', targetId: created.id, metadata: { ...input }, ipAddress: ip }, tx);
      return created;
    });
    return serializeGroup(group);
  }

  async updateGroup(id: string, input: Partial<GroupInput>, actor: AuditActor, ip: string | null) {
    const before = await this.prisma.serverGroup.findUnique({ where: { id } });
    if (!before) throw new NotFoundException();
    if (input.name && input.name !== before.name && (await this.prisma.serverGroup.findUnique({ where: { name: input.name } }))) {
      throw new ConflictException({ code: 'GROUP_NAME_TAKEN', message: 'A server group with this name already exists' });
    }
    if (input.serverType && input.serverType !== before.serverType && (await this.prisma.server.count({ where: { groupId: id } }))) {
      throw new ConflictException({ code: 'GROUP_TYPE_IN_USE', message: 'The server type cannot change while servers belong to the group' });
    }
    const group = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.serverGroup.update({ where: { id }, data: groupData(input) });
      await this.audit.record({ actor, action: 'cloud.group_updated', targetType: 'server_group', targetId: id, metadata: { changes: { ...input } }, ipAddress: ip }, tx);
      return updated;
    });
    this.publishGroup(group.id);
    return serializeGroup(group);
  }

  /** Deletes a group. Running instances must stop first; ended instances and all player data are kept. */
  async deleteGroup(id: string, actor: AuditActor, ip: string | null) {
    const group = await this.prisma.serverGroup.findUnique({ where: { id } });
    if (!group) throw new NotFoundException();
    const running = await this.prisma.server.count({ where: { groupId: id, dynamic: true, activeName: { not: null } } });
    if (running) throw new ConflictException({ code: 'GROUP_HAS_INSTANCES', message: 'Stop the running instances of this group first' });
    await this.prisma.$transaction(async (tx) => {
      await tx.serverGroup.delete({ where: { id } });
      await this.audit.record({ actor, action: 'cloud.group_deleted', targetType: 'server_group', targetId: id, metadata: { name: group.name }, ipAddress: ip }, tx);
    });
  }

  /** Assigns a static server to a group (policies, grouped views) or removes it from one. */
  async assignStaticServer(serverId: string, groupId: string | null, actor: AuditActor, ip: string | null) {
    const server = await this.prisma.server.findUnique({ where: { id: serverId } });
    if (!server) throw new NotFoundException();
    if (server.dynamic) throw new ConflictException({ code: 'DYNAMIC_INSTANCE', message: 'Dynamic instances always belong to the group they registered with' });
    if (groupId) {
      const group = await this.prisma.serverGroup.findUnique({ where: { id: groupId } });
      if (!group) throw new NotFoundException();
      if (group.serverType !== server.type) throw new ConflictException({ code: 'GROUP_TYPE_MISMATCH', message: 'The group is for another server type' });
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.server.update({ where: { id: serverId }, data: { groupId } });
      await this.audit.record({ actor, action: 'cloud.server_group_assigned', targetType: 'server', targetId: serverId, metadata: { groupId }, ipAddress: ip }, tx);
    });
    this.realtime.publish({ type: 'server.updated', serverId });
  }

  // ── Enrollment keys ───────────────────────────────────────────

  /** Creates an enrollment key. The plaintext ("<keyId>.<secret>") is returned once and never stored. */
  async createKey(groupId: string, input: { label?: string | null; expiresInDays?: number | null }, actor: AuditActor, ip: string | null) {
    const group = await this.prisma.serverGroup.findUnique({ where: { id: groupId } });
    if (!group) throw new NotFoundException();
    const keyId = ENROLLMENT_KEY_PREFIX + randomToken(12);
    const secret = randomToken(32);
    const expiresAt = input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86_400_000) : null;
    const key = await this.prisma.$transaction(async (tx) => {
      const created = await tx.cloudEnrollmentKey.create({
        data: { groupId, keyId, secretHash: sha256Hex(secret), label: input.label ?? null, expiresAt, createdByUserId: actor.userId ?? null },
      });
      await this.audit.record({ actor, action: 'cloud.enrollment_key_created', targetType: 'server_group', targetId: groupId, metadata: { keyId, label: input.label ?? null, expiresAt: expiresAt?.toISOString() ?? null }, ipAddress: ip }, tx);
      return created;
    });
    return { id: key.id, keyId, enrollmentKey: `${keyId}.${secret}`, expiresAt: expiresAt?.toISOString() ?? null };
  }

  /**
   * Revokes an enrollment key: no new registrations. Running instances keep
   * working unless `stopInstances` also revokes their credentials.
   */
  async revokeKey(groupId: string, id: string, stopInstances: boolean, actor: AuditActor, ip: string | null) {
    const key = await this.prisma.cloudEnrollmentKey.findFirst({ where: { id, groupId } });
    if (!key) throw new NotFoundException();
    let stopped = 0;
    await this.prisma.$transaction(async (tx) => {
      await tx.cloudEnrollmentKey.update({ where: { id }, data: { revokedAt: key.revokedAt ?? new Date() } });
      await this.audit.record({ actor, action: 'cloud.enrollment_key_revoked', targetType: 'server_group', targetId: groupId, metadata: { keyId: key.keyId, stopInstances }, ipAddress: ip }, tx);
    });
    if (stopInstances) {
      const running = await this.prisma.server.findMany({ where: { groupId, dynamic: true, activeName: { not: null } } });
      for (const server of running) {
        await this.prisma.$transaction((tx) => this.endInstance(tx, server, 'STOPPED', 'STOPPED', 'Credentials revoked by an administrator', new Date()));
        stopped++;
      }
    }
    this.publishGroup(groupId);
    return { stoppedInstances: stopped };
  }

  /** Ends one instance and revokes its credential; the process cannot reconnect without restarting. */
  async revokeInstance(serverId: string, actor: AuditActor, ip: string | null) {
    const server = await this.prisma.server.findUnique({ where: { id: serverId } });
    if (!server?.dynamic) throw new NotFoundException();
    await this.prisma.$transaction(async (tx) => {
      if (server.activeName !== null) await this.endInstance(tx, server, 'STOPPED', 'STOPPED', 'Revoked by an administrator', new Date());
      else await tx.serverCredential.updateMany({ where: { serverId, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.record({ actor, action: 'cloud.instance_revoked', targetType: 'server', targetId: serverId, metadata: { name: server.name, instanceId: server.instanceId }, ipAddress: ip }, tx);
    });
    this.realtime.publish({ type: 'server.updated', serverId });
  }

  // ── Registration ──────────────────────────────────────────────

  /** Verifies the enrollment key signature (HMAC, timestamp, single-use nonce) and the key's restrictions. */
  async authenticateEnrollment(req: SignedRequest) {
    const keyId = req.headers.keyId;
    if (!keyId || keyId.length > 64 || !keyId.startsWith(ENROLLMENT_KEY_PREFIX)) throw unauthorized('MISSING_KEY');
    const key = await this.prisma.cloudEnrollmentKey.findUnique({ where: { keyId }, include: { group: true } });
    if (!key) throw unauthorized('UNKNOWN_KEY');
    const check = checkSignature({ signingKeyHex: key.secretHash, method: req.method, path: req.path, timestamp: req.headers.timestamp, nonce: req.headers.nonce, signature: req.headers.signature, body: req.body });
    if (!check.ok) {
      this.logger.warn(`Rejected an instance registration for group "${key.group.name}": ${check.reason}`);
      throw unauthorized(check.reason);
    }
    const fresh = await this.redis.client.set(`mnm:nonce:${keyId}:${req.headers.nonce}`, '1', 'EX', NONCE_TTL_SECONDS, 'NX');
    if (fresh !== 'OK') throw unauthorized('REPLAYED');
    // Revocation and expiry are checked after the signature, so only the key's holder learns why.
    if (key.revokedAt) throw unauthorized('KEY_REVOKED');
    if (key.expiresAt && key.expiresAt <= new Date()) throw unauthorized('KEY_EXPIRED');
    const count = await this.redis.client.incr(`mnm:cloud:register:${keyId}:${Math.floor(Date.now() / 60_000)}`);
    if (count === 1) await this.redis.client.expire(`mnm:cloud:register:${keyId}:${Math.floor(Date.now() / 60_000)}`, 120);
    if (count > REGISTRATIONS_PER_KEY_PER_MINUTE) throw new HttpException({ code: 'REGISTRATION_RATE_LIMITED', message: 'Too many registrations with this enrollment key; retry later' }, HttpStatus.TOO_MANY_REQUESTS);
    return key;
  }

  /**
   * Registers one server process. Idempotent for retries of the same process;
   * a restarted instance (new process) gets a new row and the old one is
   * marked REPLACED once it stopped answering.
   */
  async register(req: SignedRequest, input: InstanceRegistration) {
    const key = await this.authenticateEnrollment(req);
    const group = key.group;
    const now = new Date();
    const reject = async (code: string, message: string, status = HttpStatus.CONFLICT) => {
      await this.recordEvent(this.prisma, { groupId: group.id, serverId: null, instanceName: input.name, instanceId: input.instanceId, type: 'REJECTED', message: `${code}: ${message}` });
      await this.audit.record({ actor: { type: ActorType.SERVER, name: input.name }, action: 'cloud.instance_rejected', targetType: 'server_group', targetId: group.id, metadata: { code, instanceId: input.instanceId, keyId: key.keyId }, ipAddress: req.ip });
      this.publishGroup(group.id);
      return new HttpException({ code, message }, status);
    };

    if (!group.enabled) throw await reject('GROUP_DISABLED', 'Registrations for this group are disabled', HttpStatus.FORBIDDEN);
    if (!ipAllowed(req.ip, parseNetworks(group.allowedNetworks))) throw await reject('ADDRESS_NOT_ALLOWED', 'This address may not register instances of the group', HttpStatus.FORBIDDEN);
    if (input.group && input.group.toLowerCase() !== group.name.toLowerCase()) {
      throw await reject('GROUP_MISMATCH', `The enrollment key belongs to group "${group.name}", not "${input.group}"`, HttpStatus.FORBIDDEN);
    }
    if (input.serverType !== group.serverType) throw await reject('SERVER_TYPE_MISMATCH', `Group "${group.name}" is for ${group.serverType} servers`, HttpStatus.FORBIDDEN);

    const secret = INSTANCE_SECRET_PREFIX + randomToken(32);
    const credentialKeyId = INSTANCE_KEY_PREFIX + randomToken(12);
    const expiresAt = new Date(now.getTime() + group.credentialTtlMinutes * 60_000);
    const software = input.software ? normalizeServerSoftware(input.software) : null;

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const candidates = await tx.server.findMany({
          where: { OR: [{ processId: input.processId }, { dynamic: true, instanceId: input.instanceId, activeName: { not: null } }, { activeName: input.name }] },
        });
        let retryOf: Server | null = null;
        for (const existing of candidates) {
          const decision = resolveConflict(existing, { groupId: group.id, instanceId: input.instanceId, processId: input.processId }, group, now);
          if (decision.action === 'REJECT') throw new RegistrationRejected(decision.code, decision.message);
          if (decision.action === 'RETRY') retryOf = existing;
        }
        if (retryOf) {
          await tx.serverCredential.updateMany({ where: { serverId: retryOf.id, revokedAt: null }, data: { revokedAt: now } });
          await tx.serverCredential.create({ data: { serverId: retryOf.id, keyId: credentialKeyId, secretHash: sha256Hex(secret), expiresAt } });
          return { server: retryOf, retried: true };
        }
        const replaced: string[] = [];
        for (const existing of candidates) {
          const decision = resolveConflict(existing, { groupId: group.id, instanceId: input.instanceId, processId: input.processId }, group, now);
          if (decision.action !== 'REPLACE' || replaced.includes(existing.id)) continue;
          await this.endInstance(tx, existing, 'REPLACED', 'REPLACED', `Ended without a shutdown notification; replaced by a new process of ${input.name}`, lastSeen(existing));
          replaced.push(existing.id);
        }
        const active = await tx.server.count({ where: { groupId: group.id, dynamic: true, activeName: { not: null } } });
        if (active >= group.maxInstances) throw new RegistrationRejected('GROUP_CAPACITY_REACHED', `Group "${group.name}" already has ${active} of ${group.maxInstances} instances`);

        const server = await tx.server.create({
          data: {
            name: input.name,
            activeName: input.name,
            type: input.serverType as ServerType,
            status: ServerStatus.OFFLINE,
            dynamic: true,
            groupId: group.id,
            instanceId: input.instanceId,
            processId: input.processId,
            cloudProvider: input.provider,
            templateName: input.templateName ?? group.templateName,
            lifecycle: 'STARTING',
            startedAt: now,
            pluginVersion: input.pluginVersion,
            platformVersion: input.platformVersion,
            minecraftVersion: input.minecraftVersion,
            software,
            softwareVersion: input.softwareVersion,
            regionThreading: input.regionThreading,
          },
        });
        if (replaced.length) await tx.server.updateMany({ where: { id: { in: replaced } }, data: { replacedById: server.id } });
        await tx.serverCredential.create({ data: { serverId: server.id, keyId: credentialKeyId, secretHash: sha256Hex(secret), expiresAt } });
        await tx.cloudEnrollmentKey.update({ where: { id: key.id }, data: { lastUsedAt: now, registrations: { increment: 1 } } });
        await this.recordEvent(tx, { groupId: group.id, serverId: server.id, instanceName: server.name, instanceId: server.instanceId, type: 'REGISTERED', message: input.provider === 'GENERIC' ? null : `via ${input.provider}` });
        await this.audit.record(
          {
            actor: { type: ActorType.SERVER, name: server.name },
            action: 'cloud.instance_registered',
            targetType: 'server',
            targetId: server.id,
            metadata: { group: group.name, instanceId: input.instanceId, provider: input.provider, template: server.templateName, keyId: key.keyId, software },
            ipAddress: req.ip,
          },
          tx,
        );
        return { server, retried: false };
      });
      if (group.debug || result.retried) this.logger.log(`${result.retried ? 'Re-issued credentials for' : 'Registered'} instance "${result.server.name}" of group "${group.name}" (${input.instanceId})`);
      this.realtime.publish({ type: 'server.updated', serverId: result.server.id });
      return {
        serverId: result.server.id,
        serverName: result.server.name,
        serverType: result.server.type,
        keyId: credentialKeyId,
        secret,
        expiresAt: expiresAt.toISOString(),
        policy: this.policyOf(group),
      };
    } catch (err) {
      if (err instanceof RegistrationRejected) throw await reject(err.code, err.message);
      // Two processes raced for the same name: the unique active name decides, the loser retries later.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw await reject('NAME_COLLISION', 'Another instance registered this name at the same time');
      throw err;
    }
  }

  // ── Lifecycle ─────────────────────────────────────────────────

  policyOf(group: Pick<ServerGroup, 'name' | 'inventoryPolicy' | 'statisticsScope' | 'heartbeatIntervalSeconds' | 'debug'>): InstancePolicy {
    return {
      group: group.name,
      inventoryPolicy: inventoryPolicyOf(group),
      statistics: group.statisticsScope !== 'DISABLED',
      heartbeatIntervalSeconds: group.heartbeatIntervalSeconds,
      debug: group.debug,
    };
  }

  /** Policy for a heartbeat response; null for servers outside a group. */
  async policyFor(serverId: string): Promise<InstancePolicy | null> {
    const server = await this.prisma.server.findUnique({ where: { id: serverId }, select: { group: true } });
    return server?.group ? this.policyOf(server.group) : null;
  }

  /**
   * Called after every heartbeat of a dynamic instance: STARTING/STALE → ONLINE
   * and the credential's lifetime is extended (written at most every half TTL).
   */
  async onHeartbeat(serverId: string, credentialId: string, now = new Date()) {
    const server = await this.prisma.server.findUnique({ where: { id: serverId }, include: { group: true } });
    if (!server?.dynamic) return;
    if (server.lifecycle === 'STARTING' || server.lifecycle === 'STALE') {
      const updated = await this.prisma.server.updateMany({ where: { id: serverId, lifecycle: server.lifecycle }, data: { lifecycle: 'ONLINE' } });
      if (updated.count && server.lifecycle === 'STARTING') {
        await this.recordEvent(this.prisma, { groupId: server.groupId, serverId, instanceName: server.name, instanceId: server.instanceId, type: 'ONLINE', message: null });
      }
    }
    const ttlMs = (server.group?.credentialTtlMinutes ?? 60) * 60_000;
    await this.prisma.serverCredential.updateMany({
      where: { id: credentialId, revokedAt: null, expiresAt: { lt: new Date(now.getTime() + ttlMs / 2) } },
      data: { expiresAt: new Date(now.getTime() + ttlMs) },
    });
  }

  /** The instance announced its shutdown: new players should no longer be expected there. */
  async onStopping(serverId: string) {
    const server = await this.prisma.server.findUnique({ where: { id: serverId } });
    if (!server?.dynamic || server.activeName === null) return;
    await this.prisma.server.update({ where: { id: serverId }, data: { lifecycle: 'STOPPING' } });
    await this.recordEvent(this.prisma, { groupId: server.groupId, serverId, instanceName: server.name, instanceId: server.instanceId, type: 'STOPPING', message: null });
    this.realtime.publish({ type: 'server.updated', serverId });
  }

  /** Graceful shutdown of a dynamic instance (after its pending data was delivered). */
  async onShutdown(serverId: string) {
    const server = await this.prisma.server.findUnique({ where: { id: serverId } });
    if (!server?.dynamic || server.activeName === null) return false;
    await this.prisma.$transaction((tx) => this.endInstance(tx, server, 'STOPPED', 'STOPPED', null, new Date()));
    return true;
  }

  /**
   * Monitor pass: late instances become STALE, silent ones TIMED_OUT (their
   * credentials are revoked and their players' open visits are closed at the
   * last heartbeat; the proxy's next sync corrects the current server).
   */
  async checkInstances(now = new Date()): Promise<{ stale: number; timedOut: number }> {
    const active = await this.prisma.server.findMany({ where: { dynamic: true, activeName: { not: null } }, include: { group: true } });
    let stale = 0;
    let timedOut = 0;
    for (const server of active) {
      const timings = server.group ?? { heartbeatIntervalSeconds: 15, offlineTimeoutSeconds: 90 };
      const expected = expectedLifecycle(server, timings, now);
      if (expected === 'TIMED_OUT') {
        const lastSeenAt = server.lastHeartbeatAt ?? server.startedAt ?? server.createdAt;
        const neverOnline = server.lifecycle === 'STARTING';
        const message = neverOnline
          ? `No heartbeat within ${timings.offlineTimeoutSeconds}s after registering`
          : `No heartbeat for ${timings.offlineTimeoutSeconds}s and no shutdown notification (crashed or killed)`;
        await this.prisma.$transaction((tx) => this.endInstance(tx, server, 'TIMED_OUT', neverOnline ? 'TIMED_OUT' : 'CRASHED', message, lastSeenAt));
        this.logger.warn(`Instance "${server.name}" (${server.group?.name ?? 'no group'}) timed out: ${message}`);
        timedOut++;
      } else if (expected === 'STALE' && server.lifecycle === 'ONLINE') {
        await this.prisma.server.updateMany({ where: { id: server.id, lifecycle: 'ONLINE' }, data: { lifecycle: 'STALE' } });
        this.realtime.publish({ type: 'server.updated', serverId: server.id });
        stale++;
      }
    }
    return { stale, timedOut };
  }

  /**
   * Retention: removes the history of ended instances older than the group's
   * retention period. Instance rows referenced by player history, punishments
   * or AntiCheat events are kept (archived); player data is never touched.
   */
  async cleanup(now = new Date()): Promise<{ events: number; instances: number }> {
    const groups = await this.prisma.serverGroup.findMany({ select: { id: true, retentionDays: true } });
    const defaults = { id: null as string | null, retentionDays: 14 };
    let events = 0;
    let instances = 0;
    for (const group of [...groups, defaults]) {
      const cutoff = new Date(now.getTime() - group.retentionDays * 86_400_000);
      events += (await this.prisma.serverInstanceEvent.deleteMany({ where: { groupId: group.id, at: { lt: cutoff } } })).count;
      const ended = await this.prisma.server.findMany({
        where: { dynamic: true, groupId: group.id, activeName: null, stoppedAt: { lt: cutoff } },
        select: { id: true, _count: { select: { visits: true, punishments: true, antiCheatEvents: true, currentPlayers: true } } },
        take: 1000,
      });
      const removable = ended.filter((s) => !s._count.visits && !s._count.punishments && !s._count.antiCheatEvents && !s._count.currentPlayers).map((s) => s.id);
      await this.prisma.serverCredential.deleteMany({ where: { serverId: { in: ended.map((s) => s.id) } } });
      if (removable.length) instances += (await this.prisma.server.deleteMany({ where: { id: { in: removable } } })).count;
    }
    return { events, instances };
  }

  /** Dynamic instances: running (and recently ended) or the history. */
  async listInstances(state: 'active' | 'ended') {
    const where: Prisma.ServerWhereInput =
      state === 'active'
        ? { dynamic: true, OR: [{ activeName: { not: null } }, { stoppedAt: { gte: new Date(Date.now() - RECENTLY_ENDED_MS) } }] }
        : { dynamic: true, activeName: null };
    const servers = await this.prisma.server.findMany({ where, include: { group: { select: { name: true } } }, orderBy: state === 'active' ? [{ name: 'asc' }] : [{ stoppedAt: 'desc' }], take: 500 });
    return servers.map((s) => ({ ...serializeServer(s), groupName: s.group?.name ?? null }));
  }

  async instanceEvents(serverId: string) {
    const events = await this.prisma.serverInstanceEvent.findMany({ where: { serverId }, orderBy: { at: 'desc' }, take: 50 });
    return events.map(serializeEvent);
  }

  /** Statistics scope for a reporting server (null = statistics of this group are ignored). */
  async statisticsScope(server: { id: string }): Promise<string | null> {
    const s = await this.prisma.server.findUnique({ where: { id: server.id }, select: { id: true, dynamic: true, name: true, groupId: true, group: { select: { statisticsScope: true } } } });
    if (!s) return null;
    return statisticsScopeFor(s, s.group?.statisticsScope ?? null);
  }

  async inventoryPolicy(serverId: string) {
    const s = await this.prisma.server.findUnique({ where: { id: serverId }, select: { group: { select: { inventoryPolicy: true } } } });
    return inventoryPolicyOf(s?.group);
  }

  /**
   * Ends an instance: frees its name, revokes its credentials, closes open
   * server visits (sessions stay with the proxy) and cancels inventory edits
   * that can no longer be applied. Global player data is never deleted.
   */
  private async endInstance(tx: Tx, server: Server, lifecycle: 'STOPPED' | 'TIMED_OUT' | 'REPLACED', event: InstanceEventType, message: string | null, at: Date) {
    await tx.server.update({ where: { id: server.id }, data: { lifecycle, activeName: null, status: ServerStatus.OFFLINE, onlinePlayers: 0, stoppedAt: at } });
    await tx.serverCredential.updateMany({ where: { serverId: server.id, revokedAt: null }, data: { revokedAt: new Date() } });
    // Open visits end at the last sign of life (never before they began).
    await tx.playerServerVisit.updateMany({ where: { serverId: server.id, leftAt: null, joinedAt: { lte: at } }, data: { leftAt: at } });
    const late = await tx.playerServerVisit.findMany({ where: { serverId: server.id, leftAt: null }, select: { id: true, joinedAt: true } });
    for (const visit of late) await tx.playerServerVisit.update({ where: { id: visit.id }, data: { leftAt: visit.joinedAt } });
    await tx.player.updateMany({ where: { currentServerId: server.id }, data: { currentServerId: null } });
    const pending = await tx.inventoryRevision.updateMany({
      where: { status: InventoryRevisionStatus.PENDING, inventory: { scope: server.id } },
      data: { status: InventoryRevisionStatus.CANCELLED, resultMessage: 'The server instance stopped before the change was confirmed; it may or may not have been applied in game.' },
    });
    await this.recordEvent(tx, { groupId: server.groupId, serverId: server.id, instanceName: server.name, instanceId: server.instanceId, type: event, message: [message, pending.count ? `${pending.count} pending inventory edit(s) cancelled` : null].filter(Boolean).join('; ') || null });
    if (lifecycle !== 'STOPPED' || message) {
      await this.audit.record({ actor: SYSTEM_ACTOR, action: `cloud.instance_${event.toLowerCase()}`, targetType: 'server', targetId: server.id, metadata: { name: server.name, instanceId: server.instanceId, message } }, tx);
    }
    this.realtime.publish({ type: 'server.updated', serverId: server.id });
  }

  private async recordEvent(tx: Tx | PrismaService, e: { groupId: string | null; serverId: string | null; instanceName: string | null; instanceId: string | null; type: InstanceEventType; message: string | null }) {
    await tx.serverInstanceEvent.create({ data: { ...e, message: e.message?.slice(0, 255) ?? null } });
  }

  private publishGroup(groupId: string) {
    this.realtime.publish({ type: 'server.updated', serverId: `group:${groupId}` });
  }
}

class RegistrationRejected extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function unauthorized(code: string) {
  return new UnauthorizedException({ code: `ENROLLMENT_${code}`, message: 'Instance registration was not authorised' });
}

function groupData(input: Partial<GroupInput>): Prisma.ServerGroupUpdateInput & Prisma.ServerGroupCreateInput {
  const data: Record<string, unknown> = { ...input };
  if ('allowedNetworks' in input) data.allowedNetworks = input.allowedNetworks?.trim() || null;
  if ('templateName' in input) data.templateName = input.templateName?.trim() || null;
  if ('description' in input) data.description = input.description?.trim() || null;
  return data as Prisma.ServerGroupUpdateInput & Prisma.ServerGroupCreateInput;
}

export function serializeGroup(g: ServerGroup) {
  return {
    id: g.id,
    name: g.name,
    description: g.description,
    serverType: g.serverType,
    provider: g.provider,
    templateName: g.templateName,
    enabled: g.enabled,
    maxInstances: g.maxInstances,
    inventoryPolicy: g.inventoryPolicy,
    statisticsScope: g.statisticsScope,
    heartbeatIntervalSeconds: g.heartbeatIntervalSeconds,
    offlineTimeoutSeconds: g.offlineTimeoutSeconds,
    credentialTtlMinutes: g.credentialTtlMinutes,
    retentionDays: g.retentionDays,
    allowedNetworks: g.allowedNetworks,
    debug: g.debug,
    createdAt: g.createdAt.toISOString(),
  };
}

function serializeEvent(e: { id: bigint; serverId: string | null; instanceName: string | null; instanceId: string | null; type: string; message: string | null; at: Date }) {
  return { id: e.id.toString(), serverId: e.serverId, instanceName: e.instanceName, instanceId: e.instanceId, type: e.type, message: e.message, at: e.at.toISOString() };
}

export { ACTIVE_LIFECYCLE, ENDED_LIFECYCLE };
