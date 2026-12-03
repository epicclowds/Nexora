# Cloud systems and dynamic servers

Nexora supports servers that a cloud system starts and stops on demand – CloudNet, SimpleCloud, or anything else that starts servers from a template (Docker, Pterodactyl, scripts). Every started server registers itself as its own **instance** of a **server group**, with no registration token per server.

- [How it works](#how-it-works)
- [Example: a Lobby group](#example-a-lobby-group)
- [CloudNet](#cloudnet) · [SimpleCloud](#simplecloud) · [Generic / Docker](#generic--docker--pterodactyl)
- [Configuration reference](#configuration-reference)
- [Group settings](#group-settings)
- [What happens to players, statistics and inventories](#players-statistics-and-inventories)
- [Troubleshooting](#troubleshooting)

The architecture (lifecycle, security model, conflict rules) is described in [architecture/cloud-instances.md](../architecture/cloud-instances.md).

## How it works

| | Static server | Dynamic instance |
| --- | --- | --- |
| Set up with | single-use registration token per server | one **enrollment key** per group, shared by the template |
| Credentials | `credentials.properties`, permanent until rotated | in memory only, short-lived, renewed by heartbeats |
| Name | fixed, chosen in the dashboard | from the cloud system at runtime (`Lobby-1`, `Lobby-2`, …) |
| After a restart | the same server | a **new instance**; the old one is marked *stopped* or *replaced* |
| Shown under | Servers → Static | Servers → Dynamic and Servers → Groups |

1. In **Settings → Minecraft integration → Cloud templates** create a group (e.g. `Lobby`) and an enrollment key.
2. Put the plugin and the generated `config.properties` into the cloud system's **template**. The file is identical for every instance – it contains no server name and no instance id.
3. Give the enrollment key to the template as the environment variable `NEXORA_ENROLLMENT_KEY` (recommended) or in the file.
4. Each started server reads its name and instance id from the cloud system, registers with the key and receives its own credentials. It shows up in the dashboard within a few seconds.
5. When it stops, it reports *stopping*, delivers pending data and is marked **stopped**. If it disappears without stopping (crash, killed container), it is marked **crashed** after the group's offline timeout.

The plugin decides the mode on startup (`cloud-mode`):

- `auto` (default): dynamic when an enrollment key is configured **and** a cloud system (CloudNet, SimpleCloud, `NEXORA_*` variables) or `cloud-group` is present; otherwise static. Existing installations without a key are unaffected.
- `dynamic`: always register as a dynamic instance (requires an enrollment key).
- `off`: always static (registration token / `credentials.properties`).

## Example: a Lobby group

Goal: CloudNet starts between 1 and 5 lobby servers from the template `Lobby/default`.

1. **Settings → Minecraft integration → Cloud templates → New group**
   - Group name `Lobby`, server type *Paper*, cloud system *CloudNet*, template `Lobby/default`
   - Max. concurrent instances `5`
   - Inventories *read-only* (lobby inventories are temporary), statistics *per instance*
2. **Create enrollment key**, label `cloudnet-node-1`. Copy it now – it is shown once.
3. In **Template configuration** download the ZIP. Put `plugins/Nexora/config.properties` and `Nexora-Paper-<version>.jar` into `local/templates/Lobby/default/plugins/`.
4. Add the environment variable `NEXORA_ENROLLMENT_KEY=<key>` to the CloudNet task `Lobby` (or tick *Store the key in config.properties*).
5. Start two services. **Servers → Groups → Lobby** shows `Lobby-1` and `Lobby-2` as *Online*, each with its own instance id, and the group sums their players and memory.
6. Stop `Lobby-2`: it becomes *Stopped*, its name is free again. The next service that CloudNet calls `Lobby-2` registers as a **new** instance.

The generated `config.properties` (excerpt):

```properties
backend-url=https://nexora.example.com
registration-token=
cloud-mode=dynamic
cloud-provider=cloudnet
cloud-group=Lobby
cloud-enrollment-key=
cloud-server-name=
```

## CloudNet

Tested against the file format of CloudNet v4; not tested inside a running CloudNet installation.

- The plugin reads `.wrapper/wrapper.json` in the service directory (the path can be changed with the JVM property `cloudnet.wrapper.config.path`, as CloudNet itself does).
- Used: the task name (group), the service name (`Lobby-1`), the service's unique id (instance id) and the first template (`Lobby/default`). **The connection key in that file is never read.**
- No CloudNet module or dependency is required; the plugin only reads the file.
- `NEXORA_*` variables take precedence over values from CloudNet.

## SimpleCloud

Based on the environment variables of SimpleCloud v3; not tested inside a running SimpleCloud installation.

- Used: `SIMPLECLOUD_SERVER_NAME`, `SIMPLECLOUD_GROUP`, `SIMPLECLOUD_UNIQUE_ID`. SimpleCloud does not expose the template; set `NEXORA_TEMPLATE` if you want it shown.
- Add `NEXORA_ENROLLMENT_KEY` to the group's environment.

## Generic / Docker / Pterodactyl

Set these variables per server process:

| Variable | Required | Example |
| --- | --- | --- |
| `NEXORA_ENROLLMENT_KEY` | yes (or `cloud-enrollment-key`) | `nxe_…` |
| `NEXORA_SERVER_GROUP` | yes (or `cloud-group`) | `Lobby` |
| `NEXORA_SERVER_NAME` | recommended | `Lobby-3` |
| `NEXORA_INSTANCE_ID` | recommended | container id, pod uid, `$(uuidgen)` |
| `NEXORA_TEMPLATE` | optional | `lobby-image:1.4` |

Without `NEXORA_INSTANCE_ID` the plugin generates a random id per start; without `NEXORA_SERVER_NAME` it uses `<group>-<first 6 characters of the instance id>`.

```bash
docker run -e NEXORA_ENROLLMENT_KEY=nxe_… -e NEXORA_SERVER_GROUP=Lobby \
  -e NEXORA_SERVER_NAME=Lobby-3 -e NEXORA_INSTANCE_ID=$(uuidgen) my-lobby-image
```

On a Velocity network, the backend server names in `velocity.toml` (or registered by your cloud system's proxy integration) must match the instance names, so server switches are attributed to the right instance.

## Configuration reference

| Key (`config.properties`) | Environment variable | Default | Meaning |
| --- | --- | --- | --- |
| `cloud-mode` | – | `auto` | `auto`, `dynamic` or `off` (see above) |
| `cloud-provider` | – | `auto` | `auto`, `generic`, `cloudnet`, `simplecloud` |
| `cloud-group` | `NEXORA_SERVER_GROUP` | empty | Group name; the cloud system's group/task is used when empty |
| `cloud-enrollment-key` | `NEXORA_ENROLLMENT_KEY` | empty | The group's enrollment key; the variable wins |
| `cloud-server-name` | `NEXORA_SERVER_NAME` | empty | Fixed name – leave empty in templates |
| – | `NEXORA_INSTANCE_ID` | random | Unique id of this process |
| – | `NEXORA_TEMPLATE` | – | Shown in the dashboard only |

In dynamic mode, `credentials.properties` is ignored (and never written): instance credentials stay in memory and die with the process.

## Group settings

| Setting | Default | Meaning |
| --- | --- | --- |
| Max. concurrent instances | 20 | Registrations beyond this are rejected (`GROUP_CAPACITY_REACHED`) |
| Heartbeat interval | 15 s | Sent to the instances with every heartbeat response |
| Offline timeout | 90 s | Without heartbeat for this long: *crashed* (or *timed out* if it never came online) |
| Credential lifetime | 60 min | Instance credentials expire unless renewed by heartbeats |
| History retention | 14 days | Ended instances and lifecycle events are deleted afterwards; player data is kept |
| Allowed networks | any | Optional IP/CIDR list that may register instances |
| Inventories | Editable | `EDIT`, `READ_ONLY`, `EXTERNAL`, `DISABLED` |
| Statistics | Per instance | `INSTANCE`, `INSTANCE_NAME`, `DISABLED` |
| Registrations enabled | on | Off: new instances are rejected, running ones continue |

Static servers can be assigned to a group on their detail page; they are then shown and aggregated with it, and the group's inventory and statistics policies apply.

## Players, statistics and inventories

- **Sessions:** the Velocity proxy stays responsible for player sessions. Moving between instances is a server switch, not a new connection; online counts never include a stopped instance.
- **Punishments and LuckPerms:** bans, mutes and permissions are network-wide and apply to every new instance immediately – nothing is stored per instance.
- **Statistics:** *per instance* suits temporary worlds – each instance contributes its own counters and player totals add them up exactly once. *Per instance name* suits persistent worlds (e.g. `Survival-1` restarted with the same world): instances with the same name continue the same counters. *Off* ignores statistics from the group.
- **Inventories:** *Editable* allows dashboard edits on running instances (same compare-and-set rules as static servers). *Read-only* and *External* store snapshots but refuse edits – use *External* when another plugin synchronises inventories across servers. *Disabled* sends nothing. Inventories of a stopped instance are kept as history and can no longer be edited; pending edits are cancelled when an instance stops.

## Troubleshooting

| Log message / dashboard state | Cause and fix |
| --- | --- |
| `Instance registration refused (GROUP_CAPACITY_REACHED)` | More instances than *Max. concurrent instances*. Raise the limit or check for instances stuck as *No heartbeat*. |
| `NAME_COLLISION` | Another live instance or a static server already uses the name. The cloud system must give each running instance a unique name. |
| `DUPLICATE_INSTANCE` | The same instance id is already registered by a running process. Make `NEXORA_INSTANCE_ID` unique per process, or leave it empty. |
| `ENROLLMENT_KEY_REVOKED` / `ENROLLMENT_KEY_EXPIRED` | Create a new key and update the template. |
| `ENROLLMENT_BAD_SIGNATURE` / `ENROLLMENT_UNKNOWN_KEY` | The key was copied incompletely. It has the form `nxe_<id>.<secret>`. |
| `ENROLLMENT_CLOCK_SKEW` | The server's clock differs from the backend's by more than the allowed skew; enable time synchronisation (NTP). |
| `ADDRESS_NOT_ALLOWED` | The server's address is outside the group's *allowed networks* (behind a reverse proxy, check `TRUST_PROXY`). |
| `GROUP_DISABLED` | Enable registrations for the group. |
| Instance shows *No heartbeat* | The server is not reachable from the backend or is frozen. After the offline timeout it is marked *crashed*. |
| `credentials.properties is ignored` warning | Expected in dynamic mode; delete the file from the template. |
| Instance registered as static | `cloud-mode=auto` found no key or no cloud environment. Set `cloud-mode=dynamic` to force it. |

Enable *Debug logging* on the group to log every registration attempt of that group on the backend.
