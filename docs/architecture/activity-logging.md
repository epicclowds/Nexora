# Chat and command logging

Nexora can collect chat messages and commands from every server of the network in one searchable place. **Both are off until an administrator turns them on.**

## Before you turn it on

Chat messages, command histories, player names and UUIDs are personal data. As the operator of the Minecraft network you are responsible for them. Depending on the laws that apply to you, you may have to

- have a valid legal basis for recording chat and commands,
- inform your players (privacy policy, server rules, a message when joining),
- limit who can read the logs and how long they are kept,
- answer requests for information and deletion.

This is not legal advice; ask a professional if you are unsure. Record only what you need: for example only certain server groups, no cancelled messages, short retention.

## Enabling it

**Settings → Monitoring & Logging** (`monitoring.logging.settings`). Changes that record more than before are listed and must be confirmed.

| Setting | Default | |
| --- | --- | --- |
| Record chat messages | off | Paper, Folia, Canvas |
| Record cancelled messages | off | Messages stopped by a mute or a chat filter |
| Live chat | off | Allows the real-time view |
| Maximum message length | 256 | 32–1000 characters, longer messages are shortened |
| Record commands | off | Velocity, Paper, Folia, Canvas |
| Record allowed / denied commands | on / on | Only while command logging is on |
| Arguments | approved commands | or *never store arguments* |
| Approved / sensitive / excluded commands | see below | |
| Server groups | all | Selected groups, and servers without a group |
| Retention period | 30 days | 1–365 days, separately for chat and commands. There is no unlimited setting |

Connected plugins receive the settings with their next heartbeat (seconds), without a restart. The *Collection status* table shows what every connected plugin records, how many entries wait and how many were dropped. Plugins before 1.6.0 do not support logging.

## Permissions

| Permission | Allows |
| --- | --- |
| `monitoring.chat.view` | Chat logs and the *Chat History* tab |
| `monitoring.chat.live` | Live chat |
| `monitoring.chat.export` | Export (with `monitoring.chat.view`) |
| `monitoring.commands.view` | Command logs and the *Command History* tab |
| `monitoring.commands.export` | Export (with `monitoring.commands.view`) |
| `monitoring.logging.settings` | What is recorded, collection status |
| `monitoring.logging.retention` | Retention periods, deletion and anonymisation |

Only the Owner has them by default. Grant them to other roles under **User Management → Roles**; accounts managed through LuckPerms get them through their mapped role. The backend checks them on every request, export and live subscription.

## What is recorded

**Chat:** message, player name at that time, UUID, time (UTC), server, server group, instance id, channel and scope if a chat plugin reports them, and a status:

| Status | Meaning |
| --- | --- |
| Processed | The server's chat event finished without being cancelled. **This does not prove who received the message** |
| Cancelled | A plugin or a mute stopped it |
| Unknown | Reported by a chat plugin without a known outcome |

When a plugin changed the message, both the processed and the original text are stored (*Modified*).

**Commands:** name, permitted arguments, executor (player, console, plugin, remote/RCON), time, server, group, instance id, where it was recorded and a status:

| Status | Meaning |
| --- | --- |
| Unknown | The command was submitted. Paper, Folia and Canvas do not report the outcome |
| Handled | The proxy ran the command. Its effect is not checked |
| Failed | The proxy command ended with an error |
| Denied | A plugin or the proxy visibly stopped it |

A command that Velocity forwards is recorded by the backend server that receives it, so it appears once.

### What cannot be captured

- Chat that a plugin sends without Paper's `AsyncChatEvent` and without using the API below (custom channels, cross-server chat, Discord bridges).
- Changes made after Nexora's listener (it runs last, at `MONITOR`), and whether a message was displayed to anyone.
- Command blocks, functions, and commands plugins run internally through `Bukkit.dispatchCommand`.
- Commands a backend server refuses without cancelling the event (for example missing permission): the status stays *Unknown*.
- Signs, books, anvils and private messages.

### API for chat plugins

Chat plugins with their own channels can report messages themselves:

```java
ChatLogApi api = Bukkit.getServicesManager().load(ChatLogApi.class);
if (api != null) {
    api.handleChat(this); // this plugin reports every message; the chat event is no longer recorded
    api.report(this, ChatLogEntry.builder(player.getUniqueId(), player.getName(), text)
            .channel("trade")
            .scope(ChatLogEntry.Scope.GLOBAL)
            .build());
}
```

Add the Paper plugin jar as a `compileOnly` dependency and `Nexora` as a soft dependency. The methods are thread-safe and never block. Report each message once, on the server where it was sent, and never private messages. No third-party chat plugin has been tested with this API yet.

## Sensitive commands

Arguments are removed **in the plugin, before an entry is queued**, and the backend applies the same rules again before storing it. Removed values exist nowhere: not in the database, the API, exports or Nexora's logs. (The Minecraft server's own console log is not under Nexora's control.)

1. **Always redacted, cannot be changed:** authentication and recovery commands (`/login`, `/register`, `/changepassword`, `/2fa`, `/totp`, `/auth`, …), private messages (`/msg`, `/tell`, `/w`, `/r`, `/mail`, …) and `/nexora link`. Plugin namespaces (`/authme:login`) make no difference.
2. **Sensitive commands** you add are always redacted.
3. **Approved commands** are recorded with their arguments. The default list contains moderation and common administration commands.
4. **Every other command** is recorded by name only.

In approved commands, arguments that look like secrets (`password=…`, tokens, credentials in URLs, long random strings) are still redacted. This is a safety net, not a guarantee: approve only commands that never take confidential values.

```
/login [REDACTED]
/nexora link [REDACTED]
/unknowncommand [REDACTED]
/ban ExamplePlayer 1
```

The rules are implemented twice (TypeScript and Java) and tested against the same file, `packages/shared-types/test-vectors/command-privacy.json`.

## Viewing

- **Monitoring → Chat Logs** and **Command Logs**: filters for player name or UUID, text, server, group, status, period (24 hours, 7 days, 30 days, custom) and, for commands, name, source and executor type. Filtering and paging happen in the database. Selecting a command shows its details and, where one was created at that moment, the related punishment.
- **Live Chat:** new messages appear automatically. The event stream only signals that something new exists; messages are fetched through the permission-checked API at most once per second. Up to 300 messages are kept in the browser. *Pause* stops loading; *Resume* continues.
- **Player profile → Chat History / Command History.** Nexora has no public player profiles; the tabs are visible only with the permissions above.
- **Export** as CSV or JSON with the current filters, at most 50,000 entries.

Views, exports, settings changes and deletions are recorded in the audit log. Repeated views by the same person are combined.

## Retention, deletion, anonymisation

The backend deletes expired entries automatically. **Settings → Monitoring & Logging → Delete or anonymize logs** (`monitoring.logging.retention`) works on one player's UUID, on entries older than a date, or on everything:

- **Delete** removes the entries.
- **Anonymize** removes name and UUID and keeps the text. The text itself can still identify someone.

Turning logging off stops recording immediately; existing entries stay until they expire or are deleted. Database backups keep entries until the backups are deleted.

## Reliability

- Listeners only read the event and add an entry to a queue in memory, on whichever thread the event runs. No network access, no waiting, no other Minecraft API – safe on tick threads, async chat threads and Folia/Canvas region threads.
- The queue holds 5,000 entries. When it is full the oldest entries are dropped, counted and reported.
- Batches (up to 200 entries) are sent every second in the background; after an error the plugin waits 1 s up to 60 s before it tries again.
- Every entry has a random id with a unique index in the database, so a repeated batch is not stored twice.
- On shutdown the plugin delivers what is left, for a limited time; it never blocks the shutdown indefinitely. A crash loses entries that were not sent yet.

## Verified

Unit tests cover redaction, statuses, queueing, retries and duplicates; end-to-end tests cover storage, filters, permissions, export, deletion and retention. CI checks on real servers that console commands from Velocity and Paper, including dynamic instances, reach the command log with `/login` redacted, and runs `/nexora selftest` on Paper, Folia and Canvas. Messages from real players were not tested automatically.
