# Inventory management

Staff can view and edit a player's **inventory** (41 slots: hotbar 0–8, main 9–35, boots/leggings/chestplate/helmet 36–39, offhand 40) and **Ender Chest** (27 slots) per Paper server from the player profile. Inventories are per server: every server keeps its own copy, so the dashboard selects the server first.

```
Paper plugin ──snapshot (join, quit, every 5 min, on request)──▶ backend (inventory_snapshots, revision n)
     ▲                                                              │
     │ GET pending (every 3 s)                                       │  dashboard edit (baseRevision n)
     │  ◀── revision: per-slot compare-and-set changes ─────────────┘  → inventory_revisions (PENDING)
     └── POST result: APPLIED / CONFLICT / REJECTED + fresh snapshot
```

## Edit safety

Items must never be duplicated or lost, even while the player is playing:

- **Optimistic lock.** An edit is based on the snapshot revision shown in the dashboard. If a newer snapshot arrived, the backend answers `409 STALE_REVISION` and the editor reloads.
- **One pending edit per inventory.** A second edit while one is waiting is refused (`409 PENDING_EDIT`); a pending edit can be cancelled.
- **Per-slot compare-and-set.** Every change carries the fingerprint (SHA-256 of the full serialized item) the slot must still contain. On the server, all slots are verified and all target items are built *before* any slot is touched, in a single task on the thread that owns the player (Paper: the main thread; Folia/Canvas: the player's region thread, via the entity scheduler). If any slot changed in game, nothing is applied and the revision ends as `CONFLICT`.
- **No item data from the browser.** The dashboard never sends serialized items. Moving or editing an existing item references it by fingerprint (`base`); the backend resolves the stored item data and sends it to the server, so all components (formatting, attributes, custom data) survive. New items are created from the item ID only; the server validates material, stack size and enchantments (`REJECTED` with the reason otherwise).
- **Exactly once.** A revision that was applied but whose result could not be delivered is never applied again; the plugin re-sends the result until the backend acknowledges it.

Only the fields an editor changed are sent: name, lore and enchantments of an untouched item are kept exactly as they are.

## Colours and formatting in names and lore

Custom names and every lore line accept Minecraft formatting. One syntax is used everywhere:

| Syntax | Meaning |
| --- | --- |
| `&0`–`&9`, `&a`–`&f` | Minecraft palette colours (`&a` green, `&c` red, `&6` gold, …) |
| `&l` `&o` `&n` `&m` `&k` | Bold, italic, underlined, strikethrough, obfuscated |
| `&r` | Reset to the default style |
| `&#RRGGBB` | Any RGB colour, e.g. `&#FF5555` |
| `<#RRGGBB>…</#RRGGBB>`, `<color:#RRGGBB>`, `<red>` | HEX or named colour for part of the text (MiniMessage tags) |
| `<bold>`, `<italic>`, `<!italic>`, `<reset>` | MiniMessage style tags (`<!…>` switches a style off) |
| `<gradient:#FF0000:#0000FF>…</gradient>`, `<rainbow>…</rainbow>` | Colour gradient, any number of stops |
| `\&`, `\<`, `\{`, `\\` | The literal character (e.g. `R\&D`) |

Rules: a colour code resets bold, italic etc. (as in Minecraft), so style codes follow the colour – `&#FF5555&lLegendary Sword` is red and bold. Each lore line is formatted on its own. A bare `#RRGGBB` is plain text, because it is ambiguous (`#1 Sword`). Names and lore without `&o` are not italic (Minecraft's default italic is switched off, as before); lore without a colour is shown in Minecraft's default lore colour. Malformed colours (`&#FF55`, `<#GG0000>`, unknown colour names) are reported in the editor and rejected by the backend (`400 INVALID_FORMATTING`) instead of appearing as text in the game. A line may hold up to 512 characters including codes.

**How it reaches the game.** The backend parses the text once (shared-types `item-text.ts`) into styled segments – text, colour, bold, italic, underlined, strikethrough, obfuscated – and sends them as `nameSegments` / `loreSegments` with the revision (`name` / `lore` keep the plain text). The Paper plugin builds the item's Adventure components from exactly these segments with every decoration set explicitly; it never parses formatting strings, so nothing can add click or hover events, fonts or other components. Gradients become per-character colours. The dashboard preview renders the same segments (React text nodes, never HTML) on Minecraft's dark tooltip background in both themes, so it shows what the game shows.

**Reading back.** Snapshots report the formatting of names and lore as segments (Minecraft's italic default included), and the editor shows them in the syntax above – `&c&lLegendary Sword`, or `&#RRGGBB` per character for a gradient. Formatting that segments cannot express completely (e.g. translated text or very long lines) is reported as plain text only; such a name or lore stays untouched unless it is edited. Because the formatting is part of the item itself, it survives synchronisation, reconnects and server restarts. `/nexora selftest` applies a formatted name and lore through the edit path on the running server, reads them back from the item meta and again after a serialisation round trip.

Older plugins (before 1.5.2) ignore the segments and apply the plain text.

## Server groups and dynamic instances

For servers in a [server group](cloud-instances.md) the group's inventory policy applies:

| Policy | Snapshots | Dashboard edits |
| --- | --- | --- |
| `EDIT` (default) | stored | allowed (rules above) |
| `READ_ONLY` | stored | refused (`409 INVENTORY_READ_ONLY`) |
| `EXTERNAL` | stored | refused – another plugin owns inventories (e.g. cross-server sync) |
| `DISABLED` | ignored | – |

Inventories of a dynamic instance that has stopped are kept as history and cannot be edited (`409 INSTANCE_ENDED`); edits still pending when it stopped are cancelled, with a note that the change may or may not have reached the game. The plugin applies the policy it receives with every heartbeat and refuses edits itself when the group is not `EDIT`.

## Online and offline players

Edits for a player who is online on the selected server apply within a few seconds. Edits for offline players are queued and applied the next time the player joins **that** server; the dashboard shows the queued edit until then. "Request snapshot" asks the server for a fresh copy (only while the player is online there).

## Rollback and history

Every edit is a revision with author, reason, the changed slots and its outcome (`PENDING`, `APPLIED`, `CONFLICT`, `REJECTED`, `CANCELLED`, `ROLLED_BACK`). Rolling back an applied revision creates a new revision with the inverse changes, again protected by compare-and-set: if the items were changed afterwards, the rollback ends as a conflict instead of overwriting newer state.

## Permissions and audit

| Permission | Allows |
| --- | --- |
| `players.view.inventory` | Viewing inventories, Ender Chests and history, requesting snapshots |
| `players.edit.inventory` | Creating, cancelling and rolling back edits |

Audit actions: `inventory.edit_requested`, `inventory.rollback_requested`, `inventory.revision_cancelled`, `inventory.revision_applied`, `inventory.revision_conflict`, `inventory.revision_rejected`. Changes are pushed live to open dashboards (`inventory.changed`).

## Configuration (Paper `config.properties`)

| Option | Default | Meaning |
| --- | --- | --- |
| `inventory-sync` | `true` | Synchronise player inventories |
| `enderchest-sync` | `true` | Synchronise Ender Chests |
| `inventory-sync-interval-seconds` | `300` | Periodic snapshot interval (30–3600) |
