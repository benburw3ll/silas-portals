# Architecture decision records

Each significant technical decision gets a short record: the context, the decision, the consequences and the alternatives. To add one, copy [0000-template.md](0000-template.md) to the next number. Accepted records are not rewritten. To change a decision, write a new record that supersedes the old one and update the old one's status line.

| #                                              | Decision                                                                  | Status                                       |
| ---------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------- |
| [0001](0001-platform-tauri-typescript.md)      | Tauri 2 shell + TypeScript core service + web widgets                     | Accepted                                     |
| [0002](0002-strangler-migration.md)            | Migrate incrementally beside v0.1 (strangler)                             | Accepted                                     |
| [0003](0003-storage-sqlite-drizzle.md)         | SQLite through node:sqlite + Drizzle; the database is the source of truth | Accepted                                     |
| [0004](0004-secrets.md)                        | Master key in Credential Manager, secrets encrypted in SQLite             | Accepted                                     |
| [0005](0005-api-and-contracts.md)              | Hono API, zod contracts, actions as the single unit of behaviour          | Accepted                                     |
| [0006](0006-build-time-plugins.md)             | Plugins are compiled in at build time                                     | Accepted                                     |
| [0007](0007-data-home-and-legacy-root.md)      | Data home, app identity, legacy root                                      | Accepted                                     |
| [0008](0008-ai-ledger-bridge.md)               | One AI cost ledger shared with v0.1 during the migration                  | Accepted                                     |
| [0009](0009-tooling-and-workflow.md)           | Tooling, quality gates and the branch/PR workflow                         | Accepted                                     |
| [0010](0010-shell-spike-results.md)            | Shell spike results (memory, windows, z-order)                            | Accepted                                     |
| [0011](0011-assistant-and-telegram-in-core.md) | The assistant and Telegram in core                                        | Accepted                                     |
| [0012](0012-plugin-data-modes-exports.md)      | Plugin data: tables, modes and exports                                    | Accepted; export defaults superseded by 0013 |
| [0013](0013-database-is-the-only-copy.md)      | The database is the only copy; exports only to folders the owner sets     | Accepted                                     |
| [0014](0014-plugin-telegram-commands.md)       | Plugins own Telegram commands, answered without the assistant             | Accepted                                     |
| [0015](0015-alerts-in-core.md)                 | Alerts in core: plugins declare them, core sends and routes their buttons | Accepted                                     |
| [0016](0016-plugin-secrets-callbacks-blobs.md) | Plugin secrets, loopback callbacks and blobs                              | Accepted                                     |
| [0017](0017-ring-in-core-webrtc-live-view.md)  | Ring runs in core, with live view over WebRTC                             | Accepted                                     |
