# Cloud instances and server groups

How dynamically started servers become Nexora instances. Setup instructions: [installation/cloud.md](../installation/cloud.md).

## Model

- **Server group** (`server_groups`): logical group such as `Lobby`, with its policies (capacity, timeouts, credential lifetime, inventory and statistics policy, allowed networks, retention).
- **Enrollment key** (`cloud_enrollment_keys`): belongs to one group. Handed out as `nxe_<id>.<secret>`; only `sha256(secret)` is stored (the HMAC signing key, same scheme as plugin credentials). Optional expiry, revocable, counts registrations.
- **Instance**: one row in `servers` per server **process** (`dynamic = true`, `group_id`, `instance_id`, `process_id`, `cloud_provider`, `template_name`, `lifecycle`, `started_at`, `stopped_at`, `replaced_by_id`).
- **Lifecycle event** (`server_instance_events`): registered, online, stopping, stopped, crashed, timed out, replaced, rejected – the group history in the dashboard.

`servers.name` is no longer unique. Uniqueness moved to `servers.active_name`: equal to the name for static servers and running instances, `NULL` once an instance has ended. A stopped `Lobby-2` therefore frees the name for the next `Lobby-2`, while its history keeps its own row and id. Player switches (`player-tracking.service.ts`) resolve server names through `active_name`.

## Identity

The plugin resolves the identity on startup (`CloudIdentity`, plugin-common), in this order:

1. `NEXORA_SERVER_NAME`, `NEXORA_SERVER_GROUP`, `NEXORA_INSTANCE_ID`, `NEXORA_TEMPLATE`
2. CloudNet: `.wrapper/wrapper.json` (`serviceConfiguration.serviceId` and the first template; the connection key is never read)
3. SimpleCloud: `SIMPLECLOUD_SERVER_NAME`, `SIMPLECLOUD_GROUP`, `SIMPLECLOUD_UNIQUE_ID`
4. `config.properties` (`cloud-group`, `cloud-server-name`)
5. Fallbacks: random instance id `rnd-<uuid>`, name `<group>-<id prefix>`

Every process additionally generates a random `processId` (UUID). The backend never trusts the reported name for authorisation: the **enrollment key decides the group**, a reported group that differs is rejected (`GROUP_MISMATCH`), and so is a server type that differs from the group's (`SERVER_TYPE_MISMATCH`).

## Registration

`POST /api/plugin/v1/instances/register`, signed with the enrollment key (headers `X-MNM-Key-Id: nxe_…`, timestamp, single-use nonce, HMAC-SHA256 over method, path, timestamp, nonce and body – the same contract as all plugin requests, see [plugin-protocol.md](plugin-protocol.md)).

```json
{
  "group": "Lobby", "name": "Lobby-2", "instanceId": "8d3c…", "processId": "1f0e…-uuid",
  "serverType": "PAPER", "provider": "CLOUDNET", "templateName": "Lobby/default",
  "pluginVersion": "1.5.0", "platformVersion": "…", "minecraftVersion": "26.3",
  "software": "Paper", "softwareVersion": "26.3-…", "regionThreading": false
}
```

Response: `serverId`, `serverName`, `serverType`, instance credential (`keyId` `mnm_ikey_…`, `secret` `mnm_isk_…`, `expiresAt`) and the group policy. Checks, in order:

1. Signature, timestamp window and nonce (replay protection, Redis), then key revoked / expired. Failures: `401 ENROLLMENT_<reason>`.
2. Rate limits: 60 requests/min per address (throttler) and 120 registrations/min per key (`429 REGISTRATION_RATE_LIMITED`).
3. Group enabled (`GROUP_DISABLED`), address in *allowed networks* (`ADDRESS_NOT_ALLOWED`), group and server type match.
4. In one transaction: conflict resolution (below), capacity (`GROUP_CAPACITY_REACHED`), creation of the instance and its credential, lifecycle event, audit entry (`cloud.instance_registered`; rejections `cloud.instance_rejected`).

### Conflicts

A registration is compared with existing rows that share its `processId`, a live `instanceId` or the `activeName`:

| Existing row | Result |
| --- | --- |
| Same process (retry after a lost response) | `RETRY`: new credential, previous credentials of that process revoked |
| Same process, stopped or revoked in the dashboard | `409 INSTANCE_STOPPED` – the plugin gives up until restarted |
| Same process, ended by timeout/replacement | `409 INSTANCE_ENDED` – the plugin re-registers as a new process |
| Same instance id or name, other process, **still fresh** | `409 DUPLICATE_INSTANCE` / `NAME_COLLISION` |
| Same instance id or name, other process, silent | The old row is marked `REPLACED`, the new instance registers |
| Name used by a static server | `NAME_COLLISION` |

*Fresh* means a heartbeat (or the registration) within `max(3 × heartbeat interval, 30 s)`. Two processes racing for one name are decided by the unique `active_name` index (the loser gets `NAME_COLLISION` and retries).

## Credentials

- Instance credentials live only in the plugin's memory; `credentials.properties` is neither read nor written in dynamic mode.
- They expire after the group's credential lifetime; every heartbeat extends `expiresAt` (written at most every half lifetime). An expired credential gets `401 EXPIRED`; the plugin then registers again with the enrollment key.
- Requests of ended instances are rejected with `401 INSTANCE_ENDED` (`PluginAuthGuard`).
- Revoking an enrollment key stops new registrations; *revoke and disconnect* also ends every running instance of the group (instances do not record which key registered them). *Disconnect instance* ends a single instance and revokes its credentials.

## Lifecycle

```
STARTING ──heartbeat──▶ ONLINE ──missed heartbeats──▶ STALE ──heartbeat──▶ ONLINE
   │                      │                              │
   │ never online         │ /instances/stopping          │ offline timeout
   ▼                      ▼                              ▼
TIMED_OUT             STOPPING ──/shutdown──▶ STOPPED   TIMED_OUT (event CRASHED)
                                                  (REPLACED when a successor took the name)
```

- **Graceful shutdown** (plugin `onDisable`): `POST /instances/stopping`, flush of queued events, statistics and inventory snapshots, wait for in-flight requests (bounded), then `POST /shutdown` → `STOPPED`.
- **Crash detection:** the stale-server monitor (`stale-server.monitor.ts`, every 15 s) calls `CloudService.checkInstances`: `STALE` after `max(3 × heartbeat interval, 30 s)` without a heartbeat, `TIMED_OUT` after the group's offline timeout (event `CRASHED` if it had been online, `TIMED_OUT` otherwise).
- **Ending an instance** (`endInstance`): frees the name, revokes credentials, closes open server visits at the last sign of life (never before they began), clears `currentServerId` of players on it, cancels pending inventory edits (the change may or may not have reached the game), records the event and – except for normal stops – an audit entry. Player sessions belong to the proxy and are not touched.
- **Restart:** a restarted server is a new process, so it becomes a new instance; nothing of the old process is reused.

## Retention

`MaintenanceService` runs `CloudService.cleanup` hourly: lifecycle events older than the group's retention, credentials of ended instances, and ended instance rows that nothing references any more (statistics, inventories and visits keep their rows; player data is never deleted).

## Policies

The group policy is returned in the registration response and every heartbeat response (`instance` field) and applied by the plugin at runtime (`InstancePolicy`).

- **Statistics** (`PluginStatisticsController`): scope `INSTANCE` stores counters under the instance id; `INSTANCE_NAME` under `n:` + sha256(group id / name), so instances that reuse a name continue the same counters; `DISABLED` ignores the batch. Batches are idempotent per sequence number as before, so retries never double count.
- **Inventories** (`InventoryService`): `EDIT` as for static servers; `READ_ONLY` and `EXTERNAL` store snapshots and refuse edits (`INVENTORY_READ_ONLY`); `DISABLED` ignores snapshots. Ended instances refuse edits (`INSTANCE_ENDED`). Edits use revision-based compare-and-set per slot, applied on the thread that owns the player.

## Aggregation

`summarizeGroup` (shared-types) sums only additive values of running instances – players, capacity, memory – and reports TPS and MSPT as the **worst** instance (lowest TPS, highest MSPT). Averages or sums of tick rates would be meaningless. Health: *healthy* (all running instances send heartbeats), *degraded* (some stale), *down* (only stale), *empty*.

## Paper, Folia and Canvas

The Paper plugin runs every task on the scheduler that owns its data (`scheduler/Tasks`, `RegionTasks`): players on their entity scheduler (inventories, statistics, kicks), blocks on the region scheduler, server-wide work on the global region scheduler, HTTP and serialisation asynchronously. The BukkitScheduler is not used. On Paper all of these run on the main thread; on Folia and Canvas on the owning region thread – the same code is correct on all three.

The software is detected from the server's own brand (`ServerBuildInfo.brandName()`), never inferred from available APIs: Canvas is reported as Canvas only when it says so. Region threading is detected from Folia's `RegionizedServer` class. Region-threaded servers report no TPS/MSPT (they are per region). `/nexora selftest` checks all four schedulers and a real container inventory edit on the running server; CI runs it on every tested Paper, Folia and Canvas version ([compatibility](../installation/minecraft-plugins.md#compatibility)).
