# 0003. SQLite through node:sqlite + Drizzle; the database is the source of truth

- Status: Accepted; amended by [0020](0020-data-and-database-rules.md); backups superseded by [0021](0021-encrypted-backups-recovery-key.md)
- Date: 2026-11-01
- Deciders: Benny

## Context

v0.1 keeps state in about 20 JSON, CSV, jsonl and Markdown files across `data\` and Documents. Several processes read, modify and write the same files without locks (`layout.json`, `meal-plan.json`), so updates get lost. Nothing can be queried, migrated or backed up as a unit. Native Node addons make packaging the core harder (ADR-0001).

## Decision

- **One SQLite database** in the data home (ADR-0007), in WAL mode.
- **Driver:** Node's built-in `node:sqlite`. In Node 26 it is still "release candidate" stability, but it needs no native build.
- **Queries and schema:** Drizzle ORM v1 (`drizzle-orm/node-sqlite`), pinned to exact versions while v1 is a release candidate.
- **Migrations:** `drizzle-kit` generates plain SQL migration files. Core's own migrator applies them, one folder per owner: `apps/core/migrations/core/` and `plugins/<id>/migrations/`.
- **Table naming:** each plugin owns its tables, prefixed `<plugin>_`. Core owns the unprefixed ones (`secrets`, `tokens`, `settings`, `layout`, `ai_ledger`…).
- **Versioning:**
  - The database records each owner's schema version.
  - Core refuses to open a database newer than the app.
  - A backup is taken before every migration.
- **Backups:** `backup()` runs nightly, keeping 7 daily and 4 weekly copies, and there is a restore command.
- **Time:** stored in UTC, plus an explicit `day` (the owner's local date) for anything kept per day.
- **Large files** such as photos live in a blob folder under the data home, referenced by the database.
- **Source of truth (the owner's decision):**
  - Once a plugin is cut over, the database is the source of truth.
  - Plugins that replace the owner's Documents files (weight CSV, gratitude Markdown/CSV, physique) keep writing readable copies there and to OneDrive as a one-way export.
  - Hand edits to those copies are overwritten.

## Consequences

- Transactions end the lost-update races, and migrations and backups cover everything at once.
- FTS5 search over journal text becomes possible. A test confirms that `node:sqlite` includes FTS5.
- Two release-candidate dependencies need pinning and a watchful upgrade.
- **Fallback:** Drizzle's schema does not depend on the driver. If `node:sqlite` or Drizzle v1 fails us, switching to `better-sqlite3` changes the client module only, at the cost of shipping a native addon.

## Alternatives considered

- **Keep JSON files:** no transactions, no queries, and the races remain.
- **better-sqlite3 now:** mature, but a native addon complicates the bundled core.
- **Kysely:** a fine query builder, but it lacks first-class migrations generated from the schema.
- **Files stay the source of truth, with the database as an index:** hand-editable, but hard to keep consistent, and it blocks sync later.
