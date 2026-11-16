# 0020. Data and database rules

- Status: Accepted
- Date: 2026-11-05
- Deciders: Benny, drafted by Claude
- Amends: [ADR-0003](0003-storage-sqlite-drizzle.md)

## Context

Every outcome after the rebuild adds tables: automations (O4), nudges and proposals (O5), memory, the timeline and the catalog (O6), a relay queue (O9), money (O10). ADR-0003 chose SQLite and gave each plugin its own `<id>_` tables, and ADR-0012 and ADR-0013 covered exports. Nothing says what a table should look like, so the tables of the first eight plugins have grown apart:

- **Ids:** autoincrement integers, one-row tables, natural keys (a day, a name, a path), random hex strings and outside systems' ids. There is no shared id helper.
- **Times:** almost always UTC ISO text (meal's `checked_at` is the owner's local time), under many names (`created_at`, `at`, `sent_at`, `saved_at`, `since`). Most tables record no creation time.
- **Units:** in the column name, or only in a comment: `weight_entries.lbs`, `ai_usage.usd` as a float, a battery level whose percent sign lives in the code.
- **Reach:** `ctx.db` is a handle to the whole database. "Own tables only" is a comment in the SDK, and `pnpm check` checks only the names a plugin's migrations create.
- **Calls:** plugins call the database synchronously about 76 times, 6 of them as synchronous transactions (#72). That works only because today's driver runs inside the process.

Three things make this worth settling before more tables arrive:

- A second owner must stay possible without rewriting tables (O11).
- A later move to a hosted database must stay inside one module.
- Silas reads across portals (the timeline, the catalog, recall), which only works when rows are shaped alike.

## Decision

Twelve rules. They bind every new table and column from now on. Existing tables that break them are listed under "Known exceptions".

**Who owns what**

1. **One owner per data home.** One database, with no `user_id` columns and no tenant keys. A second person gets their own home, core and database.
2. **A plugin owns its `<id>_` tables and its migrations, and no plugin reads or writes another's tables.** Shared data moves through actions and events (#155) or the shared timeline (#105). Core owns the unprefixed tables.
3. **Everything a plugin keeps can be found by its id:** its tables (`<id>_…`), its blobs (its own folder), its secrets (`<id>.<name>`) and its rows in core's tables that carry its id (`settings`, `alerts`, `jobs`). So every plugin's data can be exported whole and deleted whole, and core can do both without code from the plugin. The AI ledger keeps a deleted plugin's spending rows, because the caps count them.

**What a row looks like**

4. **Ids are time-sortable.** A table whose rows are created over time uses a UUIDv7, stored as text, from one helper in the SDK (added with the first table that needs it). A natural key stays where the row is the thing itself: one row per day, one row per outside id, a single settings row. New tables don't use autoincrement keys.
5. **Times are UTC, as ISO 8601 text with milliseconds, ending in `Z`:** `ctx.now().toISOString()`. Every table has `created_at` and `updated_at`, and any other moment is named `<what>_at`. Data kept per day also stores `day`, the owner's local date as `YYYY-MM-DD` from `ctx.dayOf()`. SQL never works a day out from a UTC time.
6. **Values are stored in standard units, with the unit beside the value.**
   - One unit per kind of quantity: kilograms, centimetres, degrees Celsius, milliseconds, percent as 0 to 100. Money is whole minor units (cents) with its ISO 4217 currency code. An amount finer than a cent is stored as whole millionths, never as a float.
   - When a column's unit never changes, the column name carries it: `weight_kg`, `duration_ms`. When it can differ from row to row (money, or a shared table of metrics), a column beside the value names it.
   - The timeline's metrics (#105) and the catalog (#106) use the same units, so a night's sleep is stored in milliseconds like any other duration.
   - Convert only for display, using the owner's units from `ctx.owner()`.
7. **Files live in blobs.** A file goes through `ctx.blobs`, and rows hold the blob's id. `ctx.blobs` takes images and MP4 video today; a new kind of file is added there first, not stored another way. A JSON column is for a small value that is always read whole. Anything that will be searched, summed or shown on the timeline gets real columns.
8. **Every table is in the catalog with a sensitivity class** (#106). The class decides which doors may show the data and what may go to AI (#112):
   - `general`: anything not named below, such as lights, usage counts and layout;
   - `health`: body, sleep, food, mood, habits and the journal;
   - `finance`: amounts of money and accounts;
   - `media`: photos, clips and audio of people or the home;
   - `secret`: keys, tokens and passwords. These live only in core's `secrets` table (ADR-0004), never in a plugin's table.

   Until the catalog exists, a new table's class is written in its plugin's README.

   A sixth class, `activity` (where the owner is and what the owner is doing), is added by [0036](0036-what-silas-may-sense.md).

**How tables change**

9. **Migrations only add:** tables, columns and indexes. A new column is nullable or has a default.
   - Dropping or renaming a table or column, or rewriting rows so that information is lost, is destructive. So is any change the migration tool can only make by rebuilding the table. A destructive change needs an ADR, and it relies on the backup core takes before applying pending migrations (ADR-0003).
   - A rename is done as add, copy and keep. Public names keep an alias (ADR-0005).
   - A merged migration is never edited: core refuses to start when a migration's checksum has changed.

**The door to the database**

10. **One async door.**
    - Plugins use only awaited `ctx.db` queries and `ctx.blobs`: no synchronous `.all()`, `.get()`, `.run()` or `.values()`, and no callback transactions.
    - Writes that must land together go as a batch of built statements, which core runs in one transaction (#72).
    - Only core's `db` module opens the database, runs raw SQL or sets a pragma. Plugins never import `node:sqlite`.
11. **Portable SQLite, and a SQLite-compatible host later.**
    - No `ATTACH`, loadable extensions or custom SQL functions. Built-in features that the hosted targets also have, such as the JSON functions and FTS5, are fine.
    - The database is local SQLite now. If it is ever hosted, the target stays SQLite-compatible (libSQL/Turso, or D1 if core ever runs on Workers), not Postgres.

**Leaving the home**

12. **Copies of stored data leave the data home in three ways only:** encrypted backups (ADR-0021), exports to folders the owner sets (ADR-0013), and an export the owner asks for (rule 3). What the AI and the doors may see is a different question, and the classes decide it (rule 8).

**What `pnpm check` enforces.** It checks the `<id>_` prefix of the tables and indexes a plugin's migrations create (rule 2, in part) and, since #72, rule 10: synchronous query calls, callback transactions and SQLite drivers under `plugins/`. Two issues add checks: #106 for rule 8, and #155 for the rest of rule 2. Until then, and for the other rules, review enforces them, and the `create-plugin` skill lists them.

**Known exceptions.** These tables were written before the rules and stay as they are. A table is not migrated only to conform. When one is next changed for its own reasons, the change follows rule 9: add the conforming column, copy, keep the old one.

- **Ids:** the tables with autoincrement or random hex ids keep them.
- **Times:** most tables lack `created_at` or `updated_at`, and meal's `checked_at` is local time.
- **Units:** `weight_entries.lbs` is in pounds. `ai_usage.usd` is a float of US dollars.
- **Names:** time columns such as `at`, `since` and `saved_at`, and meal's `date` and `week`.
- **The example plugin:** `plugins/example` shows awaited calls, but its table was written before rules 4 and 5.
- **v0.1's leftovers:** timestamps kept as the original text (`logged_at_text`, `saved_at_text`), whole JSON documents kept as one column (`physique_checkins.data`, `whoop_snapshot.json`), and `physique_files`, which is keyed by an old file path.

## Consequences

- **Easier:**
  - Any table reads like any other, so the timeline, recall and export need no per-plugin knowledge.
  - Moving to a hosted database changes core's `db` module, and the few places in core that use its raw connection, which #72 moves into it.
  - A second owner is a second home, not a migration.
- **Harder:**
  - Every database call is awaited, and #72 converts the existing ones.
  - A batch is built before it runs, so a plugin can't read, decide and write inside one transaction. The write has to carry its own guard (a `WHERE` or an `ON CONFLICT`), and a row's id has to exist before the database sees it. That is the main reason for rule 4.
  - Text ids are larger than integers. At one owner's volume that doesn't matter.
- **Watch:**
  - The known exceptions are the tables new code is most likely to copy. The skill points at the rules, not at those tables.
  - Units in a column name are only as good as review until the catalog (#106) records them.
- **Revisit if:**
  - a hosted target is actually chosen: check rule 11's list against it then;
  - O11 is unparked: rule 1 is what keeps it to packaging.

## Alternatives considered

- **A `user_id` on every table now:** every query would filter by it for good, and one missed filter would show one person's data to another, all for a second person who may never come. Separate homes are isolated by construction.
- **Postgres as the later target:** different SQL, types and migration tools, so today's schema and queries would need a layer over them now. A SQLite-compatible host keeps both as they are.
- **Autoincrement ids everywhere:** the simplest, but an id then exists only after the write, and ids collide when two sets of data meet, as in a restore or an import.
- **ULIDs:** as sortable as UUIDv7, but not a standard that databases and tools already know.
- **Times as integer milliseconds:** smaller and quicker to compare, but unreadable in the database, and every existing table and contract already uses ISO text.
- **A unit column beside every value:** for a column whose unit never changes, it repeats a constant in every row. The column name says the same thing once.
- **Letting plugins read each other's tables:** it turns every table into a public contract, so no plugin could change its own schema freely. Actions and events are the contracts.
- **Asynchronous callback transactions:** on the one connection, other plugins' awaited calls would run inside the open transaction. A batch of statements is also the shape the hosted targets offer.
- **Enforcing table ownership at run time,** with a database handle per plugin that refuses other tables: stronger than a build-time check, but the query builder has no cheap way to do it. Worth another look if a plugin ever comes from outside the repo.
