/** Thin client for the backend API, reached through the same-origin /api proxy. */

import type { AppearanceSettings, ArgumentPolicy, BrandingAssetKind, ChatLogStatus, CommandLogStatus, CommandSource, DashboardLayout, ExecutorType, KnownClient } from '@mnm/shared-types';
import type { MinecraftRank } from './rank';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly issues?: { path: string; message: string }[],
  ) {
    super(message);
  }
}

let refreshing: Promise<boolean> | null = null;

/** Single-flight refresh so parallel 401s trigger only one token rotation. */
async function refreshSession(): Promise<boolean> {
  refreshing ??= fetch('/api/auth/refresh', { method: 'POST', headers: { 'x-mnm-csrf': '1' }, credentials: 'same-origin' })
    .then((r) => r.ok)
    .catch(() => false)
    .finally(() => {
      setTimeout(() => (refreshing = null), 0);
    });
  return refreshing;
}

export async function api<T>(path: string, init: { method?: string; body?: unknown; /** Sent as is (file uploads). */ file?: Blob } = {}, retry = true): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: init.method ?? 'GET',
      headers: { 'content-type': init.file ? init.file.type || 'image/png' : 'application/json', 'x-mnm-csrf': '1' },
      body: init.file ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Network error');
  }

  if (res.status === 401 && retry && !path.startsWith('/auth/login') && !path.startsWith('/auth/refresh')) {
    if (await refreshSession()) return api<T>(path, init, false);
  }

  const text = await res.text();
  const data = text ? safeJson(text) : null;
  if (!res.ok) {
    const body = (data ?? {}) as { code?: string; message?: string; issues?: { path: string; message: string }[] };
    throw new ApiError(res.status, body.code ?? 'ERROR', body.message ?? res.statusText, body.issues);
  }
  return data as T;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Maps an error to a translation key in the `errors` namespace. */
export function errorKey(err: unknown): 'generic' | 'network' | 'forbidden' | 'notFound' | 'validation' | 'conflict' {
  if (!(err instanceof ApiError)) return 'generic';
  if (err.status === 0 || err.status === 502) return 'network';
  if (err.status === 403) return 'forbidden';
  if (err.status === 404) return 'notFound';
  if (err.status === 400) return 'validation';
  if (err.status === 409) return 'conflict';
  return 'generic';
}

// ── Response types ──────────────────────────────────────────────

export interface Me {
  id: string;
  username: string;
  email: string;
  roleId: string;
  roleKey: string;
  rolePriority: number;
  permissions: string[];
  locale: string | null;
  theme: 'dark' | 'light' | 'system' | null;
  timezone: string | null;
}

export interface SetupStatus {
  initialized: boolean;
  version: string;
  networkName: string | null;
  database: { connected: boolean; version: string | null; migrationsApplied: number | null; pendingMigrations: boolean | null };
  redis: { connected: boolean };
}

export interface Language {
  locale: string;
  name: string;
  nativeName: string;
  enabled: boolean;
  isDefault: boolean;
  bundled?: boolean;
  customized?: boolean;
  customUpdatedAt?: string | null;
  missingKeys?: number | null;
}

export interface ServerInfo {
  id: string;
  name: string;
  type: 'VELOCITY' | 'PAPER';
  status: 'PENDING' | 'ONLINE' | 'OFFLINE' | 'DISABLED';
  enabled: boolean;
  minecraftVersion: string | null;
  pluginVersion: string | null;
  platformVersion: string | null;
  onlinePlayers: number | null;
  maxPlayers: number | null;
  tps: number | null;
  mspt: number | null;
  memoryUsedBytes: string | null;
  memoryMaxBytes: string | null;
  cpuLoad: number | null;
  lastHeartbeatAt: string | null;
  createdAt: string;
  software?: string | null;
  softwareVersion?: string | null;
  regionThreading?: boolean | null;
  groupId?: string | null;
  groupName?: string | null;
  dynamic?: boolean;
  instanceId?: string | null;
  cloudProvider?: CloudProvider | null;
  templateName?: string | null;
  lifecycle?: InstanceLifecycle | null;
  startedAt?: string | null;
  stoppedAt?: string | null;
  replacedById?: string | null;
}

export type CloudProvider = 'GENERIC' | 'CLOUDNET' | 'SIMPLECLOUD';
export type InstanceLifecycle = 'STARTING' | 'ONLINE' | 'STALE' | 'STOPPING' | 'STOPPED' | 'TIMED_OUT' | 'REPLACED';
export type InventoryPolicy = 'EDIT' | 'READ_ONLY' | 'EXTERNAL' | 'DISABLED';
export type StatisticsScope = 'INSTANCE' | 'INSTANCE_NAME' | 'DISABLED';
export type GroupHealth = 'HEALTHY' | 'DEGRADED' | 'DOWN' | 'EMPTY';

export interface ServerGroupSettings {
  name: string;
  description: string | null;
  serverType: 'PAPER' | 'VELOCITY';
  provider: CloudProvider;
  templateName: string | null;
  enabled: boolean;
  maxInstances: number;
  inventoryPolicy: InventoryPolicy;
  statisticsScope: StatisticsScope;
  heartbeatIntervalSeconds: number;
  offlineTimeoutSeconds: number;
  credentialTtlMinutes: number;
  retentionDays: number;
  allowedNetworks: string | null;
  debug: boolean;
}

export interface GroupSummary {
  running: number;
  stale: number;
  players: number;
  capacity: number | null;
  memoryUsedBytes: string | null;
  memoryMaxBytes: string | null;
  lowestTps: number | null;
  highestMspt: number | null;
  software: string[];
  health: GroupHealth;
}

export interface ServerGroup extends ServerGroupSettings {
  id: string;
  createdAt: string;
  activeKeys: number;
  summary: GroupSummary;
  instances: ServerInfo[];
  last24h: { started: number; stopped: number; crashed: number; rejected: number };
}

export interface InstanceEvent {
  id: string;
  serverId: string | null;
  instanceName: string | null;
  instanceId: string | null;
  type: 'REGISTERED' | 'ONLINE' | 'STOPPING' | 'STOPPED' | 'CRASHED' | 'TIMED_OUT' | 'REPLACED' | 'REJECTED';
  message: string | null;
  at: string;
}

export interface EnrollmentKeyInfo {
  id: string;
  keyId: string;
  label: string | null;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  registrations: number;
}

export interface ServerGroupDetail extends ServerGroupSettings {
  id: string;
  createdAt: string;
  summary: GroupSummary;
  instances: ServerInfo[];
  keys: EnrollmentKeyInfo[];
  events: InstanceEvent[];
}

export interface CreatedEnrollmentKey {
  id: string;
  keyId: string;
  enrollmentKey: string;
  expiresAt: string | null;
}

export interface AuditEntry {
  id: string;
  actorType: string;
  actorUserId: string | null;
  actorName: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  metadata: unknown;
  createdAt: string;
}

export interface Page<T> {
  total: number;
  page: number;
  pageSize: number;
  items: T[];
}

export interface DashboardSummary {
  generatedAt: string;
  timezone: string;
  onlinePlayers: number;
  totalPlayers: number;
  newPlayersToday: number;
  connectionsToday: number;
  playerRecord: { count: number; at: string } | null;
  activeBans: number;
  activeMutes: number;
  anticheatToday: number;
  servers: ServerInfo[] | null;
  recentActivity: AuditEntry[] | null;
}

export interface RegistrationTokenResult {
  id: string;
  token: string;
  serverType: 'VELOCITY' | 'PAPER';
  serverName: string;
  expiresAt: string;
}

export interface RegistrationStatus {
  id: string;
  serverType: 'VELOCITY' | 'PAPER';
  serverName: string;
  expiresAt: string;
  usedAt: string | null;
  status: 'PENDING' | 'REGISTERED' | 'EXPIRED';
  server: { id: string; name: string; status: ServerInfo['status']; lastHeartbeatAt: string | null; pluginVersion: string | null; minecraftVersion: string | null } | null;
}

export interface ManagedPluginSettings {
  language: string | null;
  statisticsEnabled: boolean | null;
  statisticsCategories: string[] | null;
  statisticsIntervalSeconds: number | null;
  inventorySync: boolean | null;
  enderChestSync: boolean | null;
  inventorySyncIntervalSeconds: number | null;
  appealUrl: string | null;
  messages: Record<string, Record<string, string>>;
}

export interface StoredPluginSettings {
  revision: number;
  settings: ManagedPluginSettings;
  updatedAt: string | null;
}

export interface ModerationPreset {
  id: string;
  name: string;
  type: PunishmentType;
  reason: string;
  durationSeconds: number | null;
}

export interface PlayerListItem {
  uuid: string;
  username: string;
  online: boolean;
  currentServer: { id: string; name: string } | null;
  firstSeenAt: string;
  lastSeenAt: string;
  totalPlaytimeSeconds: number;
  connectionCount: number;
  /** LuckPerms rank (lists, 1.4.0+); null when not synchronised. */
  minecraftRank?: MinecraftRank | null;
}

/** Detected client of a connection: name is a known client key or null (Unknown). */
export interface ClientInfo {
  name: KnownClient | null;
  status: 'DETECTED' | 'UNRECOGNIZED' | 'NONE';
  source: 'BRAND' | 'INTEGRATION' | null;
  detectedAt: string | null;
  /** Raw reported brand; only present for staff allowed to see it. */
  brand?: string | null;
}

export interface PlayerSessionInfo {
  id: string;
  proxy: { id: string; name: string } | null;
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number | null;
  servers: { server: { id: string; name: string }; joinedAt: string; leftAt: string | null }[];
  connection: { clientProtocol: number | null; client: ClientInfo; ipAddress?: string | null; virtualHost?: string | null } | null;
}

export interface PlayerProfile extends PlayerListItem {
  gamemode: string | null;
  clientVersion: string | null;
  clientProtocol: number | null;
  /** Raw brand (only for staff allowed to see it). */
  clientBrand: string | null;
  /** Client of the current or latest connection. */
  client: ClientInfo | null;
  rank: string | null;
  /** LuckPerms rank from the proxy; null when not synchronised. */
  minecraftRank: MinecraftRank | null;
  skinModel: string | null;
  activePlaytimeSeconds: number | null;
  afkSeconds: number | null;
  names: { username: string; firstSeenAt: string; lastSeenAt: string }[];
  canViewConnectionData: boolean;
  sessions: PlayerSessionInfo[];
}

export interface ServerDetail extends ServerInfo {
  connectedPlayers: number;
  openProxySessions: number;
  credentials: { id: string; keyId: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null; expiresAt?: string | null }[];
  inventoryPolicy?: InventoryPolicy;
  statisticsScope?: StatisticsScope | null;
}

export interface RotatedCredentials {
  serverId: string;
  serverName: string;
  keyId: string;
  secret: string;
}

export type PunishmentType = 'BAN' | 'TEMP_BAN' | 'MUTE' | 'TEMP_MUTE' | 'KICK' | 'WARNING' | 'BLACKLIST';
export type PunishmentStatus = 'ACTIVE' | 'EXPIRED' | 'REVOKED';

export interface Punishment {
  id: string;
  type: PunishmentType;
  status: PunishmentStatus;
  revocable: boolean;
  reason: string;
  source: 'COMMAND' | 'DASHBOARD' | 'ANTICHEAT' | 'API' | 'CONSOLE';
  target: { uuid: string; username: string; online: boolean };
  issuer: { type: string; name: string; uuid: string | null; userId: string | null };
  server: { id: string; name: string } | null;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  revokedReason: string | null;
  /** Optimistic lock token for edits. */
  version: number;
  updatedAt: string | null;
  evidenceCount: number;
  /** Reason preset used (snapshot at creation). */
  preset: { category: PresetCategory; numericId: number; name: string | null } | null;
}

export interface PunishmentDetail extends Punishment {
  staffNote?: string | null;
  needsReview: boolean;
  durationEditable: boolean;
  reactivatable: boolean;
}

export type EvidenceType = 'VIDEO' | 'SCREENSHOT' | 'IMAGE' | 'LINK' | 'TEXT' | 'NOTE';

export interface Evidence {
  id: string;
  punishmentId: string;
  /** One of EvidenceType, or a system type such as ANTICHEAT. */
  type: string;
  title: string | null;
  url: string | null;
  description: string | null;
  visibility: 'STAFF' | 'PUBLIC';
  version: number;
  system: boolean;
  createdAt: string;
  createdBy: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

export type HistoryAction =
  | 'CREATED'
  | 'REASON_CHANGED'
  | 'DURATION_EXTENDED'
  | 'DURATION_SHORTENED'
  | 'MADE_PERMANENT'
  | 'MADE_TEMPORARY'
  | 'NOTE_CHANGED'
  | 'EVIDENCE_ADDED'
  | 'EVIDENCE_UPDATED'
  | 'EVIDENCE_REMOVED'
  | 'REVOKED'
  | 'REACTIVATED';

export interface PunishmentHistoryEntry {
  id: string;
  action: HistoryAction;
  previousValues: Record<string, unknown> | null;
  newValues: Record<string, unknown> | null;
  actor: { type: string; name: string };
  note: string | null;
  createdAt: string;
}

export interface PlayerPunishments extends Page<Punishment> {
  active: { ban: Punishment | null; mute: Punishment | null };
}

export interface PlayerNote {
  id: string;
  content: string;
  author: { id: string; username: string } | null;
  createdAt: string;
}

// ── Updates ─────────────────────────────────────────────────────────

export type ComponentState = 'current' | 'outdated' | 'newer' | 'unknown';
export type PluginCompatibilityState = 'compatible' | 'recommended' | 'incompatible' | 'unknown';

export interface ReleaseAsset {
  name: string;
  size: number;
  url: string;
}

export interface ReleaseInfo {
  version: string;
  tag: string;
  name: string;
  url: string;
  publishedAt: string | null;
  prerelease: boolean;
  /** Markdown from GitHub – untrusted, rendered as text. */
  notes: string;
  assets: ReleaseAsset[];
  pluginAssets: { velocity: ReleaseAsset | null; paper: ReleaseAsset | null };
  compatibility: { minPluginVersion?: string; minUpgradeFrom?: string } | null;
}

export interface UpdateSettings {
  enabled: boolean;
  checkIntervalHours: number;
  channel: 'stable' | 'prerelease';
  dashboardNotifications: boolean;
  minecraftNotifications: boolean;
  notificationCooldownHours: number;
  manualChecks: boolean;
}

export interface UpdateStatus {
  settings: UpdateSettings;
  installed: { backend: string };
  latest: ReleaseInfo | null;
  backend: { version: string; state: ComponentState };
  updateAvailable: boolean;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  verification: 'up-to-date' | 'update-available' | 'unable-to-verify';
  lastError: { code: 'NETWORK' | 'TIMEOUT' | 'RATE_LIMITED' | 'TOKEN_INVALID' | 'HTTP_ERROR' | 'INVALID_RESPONSE'; status?: number; at: string } | null;
  rateLimitedUntil: string | null;
  nextCheckAt: string | null;
  rateLimit: { limit: number | null; remaining: number | null; resetAt: string | null; resource: string | null } | null;
  /** A GitHub token is configured on the server (the token itself is never sent to the browser). */
  authenticated: boolean;
  releasesPage: string;
  servers: { id: string; name: string; type: 'VELOCITY' | 'PAPER'; status: string; pluginVersion: string | null; state: ComponentState; compatibility: PluginCompatibilityState }[];
  warnings: { code: 'UPGRADE_PATH' | 'PLUGIN_INCOMPATIBLE' | 'PLUGIN_VERSION_UNKNOWN'; version?: string; server?: string }[];
}

export interface UpdateNotification {
  currentVersion: string;
  latestVersion: string;
  publishedAt: string | null;
  url: string;
  name: string;
  notes: string;
}

// ── Punishment reason presets ───────────────────────────────────────

export type PresetCategory = 'BAN' | 'MUTE' | 'KICK' | 'WARN';
export type CommandMode = 'PRESET_ONLY' | 'FREE_TEXT' | 'HYBRID';

export interface PunishmentPreset {
  id: string;
  category: PresetCategory;
  /** Reason ID used in commands (/ban Steve 1) – not a punishment ID. */
  numericId: number;
  name: string;
  reason: string;
  description: string | null;
  durationSeconds: number | null;
  permanent: boolean;
  permission: string;
  canonicalPermission: boolean;
  enabled: boolean;
  archived: boolean;
  archivedAt: string | null;
  sortOrder: number;
  version: number;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
}

export interface UsablePresets {
  mode: CommandMode;
  permissionSource: 'ROLE' | 'LUCKPERMS';
  blockedReason: 'STALE_PERMISSIONS' | 'NO_PERMISSION_DATA' | null;
  customReasons: boolean;
  durationOverride: boolean;
  permanentOverride: boolean;
  presets: PunishmentPreset[];
}

// ── Chat and command logs ───────────────────────────────────────

export interface LogPage<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ChatLogEntry {
  id: string;
  playerUuid: string | null;
  username: string | null;
  message: string;
  originalMessage: string | null;
  status: ChatLogStatus;
  channel: string | null;
  scope: 'GLOBAL' | 'LOCAL' | null;
  source: string;
  server: string;
  group: string | null;
  instanceId: string | null;
  at: string;
}

export interface CommandLogEntry {
  id: string;
  executorUuid: string | null;
  executorName: string | null;
  executorType: ExecutorType;
  command: string;
  arguments: string | null;
  redacted: boolean;
  source: CommandSource;
  status: CommandLogStatus;
  server: string;
  group: string | null;
  instanceId: string | null;
  at: string;
  receivedAt: string;
}

export interface CommandLogDetail extends CommandLogEntry {
  relatedPunishment: { id: string; type: PunishmentType; reason: string; target: { uuid: string; username: string } } | null;
}

export interface LogFilterOptions {
  groups: { id: string; name: string }[];
  servers: { name: string; type: 'VELOCITY' | 'PAPER' }[];
  chat: { enabled: boolean; live: boolean; retentionDays: number };
  commands: { enabled: boolean; retentionDays: number };
}

export interface LoggingSettings {
  chat: { enabled: boolean; groupIds: string[] | null; recordCancelled: boolean; liveEnabled: boolean; maxMessageLength: number; retentionDays: number };
  commands: {
    enabled: boolean;
    groupIds: string[] | null;
    recordAllowed: boolean;
    recordDenied: boolean;
    argumentPolicy: ArgumentPolicy;
    fullArgumentCommands: string[];
    sensitiveCommands: string[];
    excludedCommands: string[];
    retentionDays: number;
  };
}

export interface LogCollector {
  id: string;
  name: string;
  type: 'VELOCITY' | 'PAPER';
  group: string | null;
  pluginVersion: string | null;
  chat: boolean;
  commands: boolean;
  queue: { pending: number; capacity: number; dropped: number } | null;
}

// ── Appearance ──────────────────────────────────────────────────

export interface Appearance extends AppearanceSettings {
  network: { name: string; description: string } | null;
  assets: Partial<Record<BrandingAssetKind, string>>;
}

export interface DashboardLayoutState {
  layout: DashboardLayout;
  networkDefault: DashboardLayout;
  personal: boolean;
}
