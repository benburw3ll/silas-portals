# Architecture decision records

Each significant technical decision gets a short record: the context, the decision, the consequences and the alternatives. To add one, copy [0000-template.md](0000-template.md) to the next number. Accepted records are not rewritten. To change a decision, write a new record that supersedes the old one and update the old one's status line.

v0.1 was retired at M8 (2026-11-05). Records written during the migration describe the two systems as they were then; each one whose decision depended on v0.1 carries a short note at the top saying what no longer applies.

| #                                                     | Decision                                                                  | Status                                                                     |
| ----------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [0001](0001-platform-tauri-typescript.md)             | Tauri 2 shell + TypeScript core service + web widgets                     | Accepted                                                                   |
| [0002](0002-strangler-migration.md)                   | Migrate incrementally beside v0.1 (strangler)                             | Accepted; completed at M8                                                  |
| [0003](0003-storage-sqlite-drizzle.md)                | SQLite through node:sqlite + Drizzle; the database is the source of truth | Accepted; amended by 0020; backups superseded by 0021                      |
| [0004](0004-secrets.md)                               | Master key in Credential Manager, secrets encrypted in SQLite             | Accepted; v0.1 parts ended at M8; service name superseded by 0018          |
| [0005](0005-api-and-contracts.md)                     | Hono API, zod contracts, actions as the single unit of behaviour          | Accepted; amended by 0026                                                  |
| [0006](0006-build-time-plugins.md)                    | Plugins are compiled in at build time                                     | Accepted; v0.1 parts ended at M8; permissions filled by 0026               |
| [0007](0007-data-home-and-legacy-root.md)             | Data home, app identity, legacy root                                      | Accepted; v0.1 parts ended at M8; names superseded by 0018                 |
| [0008](0008-ai-ledger-bridge.md)                      | One AI cost ledger shared with v0.1 during the migration                  | Accepted; v0.1 parts ended at M8; cap amounts superseded by 0023           |
| [0009](0009-tooling-and-workflow.md)                  | Tooling, quality gates and the branch/PR workflow                         | Accepted; v0.1 parts ended at M8; one PR per step superseded by 0042       |
| [0010](0010-shell-spike-results.md)                   | Shell spike results (memory, windows, z-order)                            | Accepted; windows mode removed by 0039                                     |
| [0011](0011-assistant-and-telegram-in-core.md)        | The assistant and Telegram in core                                        | Accepted; v0.1 parts ended at M8; amended by 0022, 0023 and 0024           |
| [0012](0012-plugin-data-modes-exports.md)             | Plugin data: tables, modes and exports                                    | Accepted; export defaults superseded by 0013; v0.1 parts ended at M8       |
| [0013](0013-database-is-the-only-copy.md)             | The database is the only copy; exports only to folders the owner sets     | Accepted; v0.1 parts ended at M8; amended by 0029                          |
| [0014](0014-plugin-telegram-commands.md)              | Plugins own Telegram commands, answered without the assistant             | Accepted; v0.1 parts ended at M8                                           |
| [0015](0015-alerts-in-core.md)                        | Alerts in core: plugins declare them, core sends and routes their buttons | Accepted; v0.1 parts ended at M8                                           |
| [0016](0016-plugin-secrets-callbacks-blobs.md)        | Plugin secrets, loopback callbacks and blobs                              | Accepted; v0.1 parts ended at M8                                           |
| [0017](0017-ring-in-core-webrtc-live-view.md)         | Ring runs in core, with live view over WebRTC                             | Accepted; v0.1 parts ended at M8                                           |
| [0018](0018-the-product-is-silas-portals.md)          | The product is Silas Portals; the assistant is Silas                      | Accepted; "portal" redefined by 0022                                       |
| [0019](0019-one-hub-many-screens.md)                  | One hub, many screens                                                     | Accepted; the hub's own windows load the UI from core since 0027           |
| [0020](0020-data-and-database-rules.md)               | Data and database rules: twelve rules for every new table                 | Accepted                                                                   |
| [0021](0021-encrypted-backups-recovery-key.md)        | Encrypted backups to a folder the owner picks, and a recovery key         | Accepted; amended by 0029                                                  |
| [0022](0022-silas-one-assistant-many-doors.md)        | Silas, one assistant, many doors; Telegram stays the everyday door        | Accepted                                                                   |
| [0023](0023-ai-budget-and-routing.md)                 | AI budget and routing: caps as settings, Haiku first, one brain           | Accepted                                                                   |
| [0024](0024-telegram-door-holds.md)                   | The Telegram door holds: the poller never gives up, every update answered | Accepted                                                                   |
| [0025](0025-portal-masters.md)                        | Portal masters: one brain, a charter per portal                           | Accepted                                                                   |
| [0026](0026-portals-talk-through-core.md)             | Portals talk through core: declared events and actions                    | Accepted                                                                   |
| [0027](0027-the-shell-loads-its-ui-from-core.md)      | The shell loads its UI from core                                          | Accepted                                                                   |
| [0028](0028-voice-notes-become-text.md)               | Voice notes become text: a transcriber in the AI service, off by default  | Accepted                                                                   |
| [0029](0029-where-the-data-lives.md)                  | Where the data lives: encrypted at rest on the hub, hosted later          | Accepted                                                                   |
| [0030](0030-the-desktop-scene.md)                     | The desktop scene: its windows, tokens and recovery (narrows 0010)        | Accepted; decision 3 superseded by 0031; styles and mode default by 0039   |
| [0031](0031-the-hub-screen.md)                        | The hub screen: the hub opens on its own surface beside the gate          | Accepted                                                                   |
| [0032](0032-a-slot-runs-a-portals-card.md)            | A slot may run its portal's own card                                      | Accepted; slot count removed by 0040                                       |
| [0033](0033-nudges-and-the-light-lock.md)             | Nudges and the light lock                                                 | Accepted                                                                   |
| [0034](0034-the-echo-through-a-matter-bridge.md)      | The Echo through a Matter bridge on the home network                      | Proposed; the security review passed with conditions (#493)                |
| [0035](0035-the-desktop-board.md)                     | The desktop board: every shown widget on one grouped, computed board      | Rejected 2026-11-19: the console replaced the board (0039)                 |
| [0036](0036-what-silas-may-sense.md)                  | What Silas may sense, and how it is kept                                  | Proposed; amends 0020 (the class list), 0024 (a shared location)           |
| [0037](0037-rules-from-a-portals-body.md)             | Rules made and managed from a portal's body                               | Proposed; amends 0025 and 0033 (a rule per bulb, 6 owner actions)          |
| [0038](0038-the-console-and-pinned-bodies.md)         | The console gate style, and bodies kept open on the desktop               | Accepted for building; amends 0030; amended by 0039, 0040 and 0049         |
| [0039](0039-the-console-is-the-only-desktop.md)       | The console is the only desktop                                           | Accepted 2026-11-19; supersedes 0010 as the owner-facing mode, amends 0038 |
| [0040](0040-one-list-for-what-sits-on-the-desktop.md) | One list for what sits on the desktop                                     | Accepted for building; amends 0032 and 0038                                |
| [0041](0041-photos-keeps-every-door-photo.md)         | Photos keeps every door photo, with a copy in a folder of its own         | Accepted 2026-11-19; narrows 0013 (a folder per portal) and #746           |
| [0042](0042-one-pr-per-batch.md)                      | One PR per batch of issues, with no size line                             | Accepted 2026-11-19; supersedes 0009's one PR per step                     |
| [0043](0043-the-meal-plan-is-a-list-of-foods.md)      | The meal plan is a list of foods, with optional folders                   | Accepted 2026-11-20; narrows the Meals body of the v1 screens              |
| [0044](0044-amazon-orders-by-export-cart-by-link.md)  | Amazon: orders from the export, the cart by a link                        | Accepted 2026-11-20; point 1 amended by 0051 (0047 superseded)             |
| [0045](0045-deals-hunts-with-capped-web-search.md)    | Deals hunts the web through core's capped AI service                      | Accepted 2026-11-20                                                        |
| [0046](0046-a-kept-body-can-be-moved.md)              | A kept body can be moved, and a portal may ask for a larger one           | Accepted for building 2026-11-20; amends 0038                              |
| [0047](0047-amazon-orders-from-gmail.md)              | Amazon: new orders from the order emails, through read-only Gmail         | Superseded by 0051                                                         |
| [0048](0048-a-rings-glance-shape.md)                  | A sixth glance shape: rings                                               | Accepted 2026-11-20; amends 0030 and 0032                                  |
| [0049](0049-the-prompt-is-a-row-of-the-console.md)    | The prompt is a row of the console, and what it plans waits for an OK     | Accepted for building 2026-11-21; narrows 0038, 0025 and #504              |
| [0050](0050-a-conversation-keeps-one-plan-open.md)    | A conversation with Silas keeps one plan open, on both chat doors         | Accepted for building 2026-11-22; extends 0049, narrows 0025 (Telegram)    |
| [0051](0051-amazon-orders-from-the-owners-browser.md) | Amazon: orders from the owner's own browser; the Gmail connection goes    | Accepted in part 2026-11-22: reading orders waits on the owner             |
