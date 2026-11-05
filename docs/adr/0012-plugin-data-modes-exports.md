# 0012. Plugin data: tables, modes and exports

- Status: Accepted; its export defaults are superseded by [ADR-0013](0013-database-is-the-only-copy.md) (no exports unless the owner sets folders; shadow imports read `ctx.legacyDocuments`)
- Date: 2026-11-03
- Deciders: Benny, drafted by Claude

> **Since M8 (2026-11-05):** there are no plugin modes: every plugin runs in write mode. `replaces`, `ctx.mode()`, re-imports, parity checks, `cli plugins mode` and `cli plugins export` are gone. Tables, `ctx.db` and exports stand, with ADR-0013's defaults.

## Context

M4 ports v0.1's Weight and Gratitude widgets. They are the first plugins that own personal records, not just a view of someone else's data:

- **Weight** keeps `Documents\Weight\weight-log.csv` (`date,weight_lbs,logged_at`).
- **Gratitude** keeps `Documents\Gratitude\gratitude-<year>.md`, an append-only `gratitude-all.csv` and `reflections\reflection-<day>.md`.
- **Two writers each:** the widget, and the hub's bot tool (`weight_log`, `gratitude_add`).
- **Mirrors:** both copy their files to `data\<widget>-backup\` and to OneDrive, but only when Documents isn't already inside OneDrive.

What the platform had before this ADR:

- **No database handle.** A plugin could ship migrations (ADR-0003, `definePlugin({ migrations })`), but its actions and jobs had no way to reach its tables.
- **No read-only mode.** ADR-0002's shadow mode had nothing behind it. Usage only reads files v0.1 writes, so it never needed one.
- **No exports.** ADR-0003 makes the database the source of truth and promises readable copies in Documents/OneDrive, but nothing wrote them.
- **The cutover template** lists four separate steps: turn writes on, turn exports on, stop bridging v0.1's actions, and move the assistant's area. Missing any one of them leaves two writers on the same files.

## Decision

**Tables**

- Actions and jobs get `ctx.db`, a Drizzle handle on core's one SQLite connection.
- A plugin's tables and indexes are named `<id>_…` (with `-` written as `_`). Its drizzle-kit migrations live in `plugins/<id>/migrations/`, and core applies them after its own (ADR-0003).
- `check-plugins` refuses a migration that creates a table or index without the prefix.
- Built-in plugins are trusted code (ADR-0006), so the prefix is checked at build time, not enforced at runtime. Sandboxed plugins, when they come, get no raw handle.
- Tests use an in-memory database with the plugin's migrations applied (`testDb()` in `@widgetbutler/sdk/testing`).

**Modes: the cutover switch**

- A plugin that replaces a v0.1 widget says so in its manifest: `replaces: { widget, actions }`. `widget` is v0.1's widget key, which is also the assistant's area key. `actions` lists that widget's hub actions.
- Each such plugin has a **mode**, `shadow` or `write`, stored in core's `settings` table under the plugin's id. It starts in `shadow`. A plugin without `replaces` is always in `write`.
- `ctx.mode()` tells plugin code which mode it is in. Core reads the mode once at start, so a change takes effect when the shell restarts core.
- **In shadow**, core enforces the following, so no plugin has to remember to:
  - its actions marked `mutates: true` are refused with a 409 `read_only`;
  - `ctx.exports.write()` and `ctx.ai` are refused, so v0.1 stays the only writer and nothing is charged twice;
  - jobs that declare `mode: 'write'` don't run. Jobs that declare `mode: 'shadow'` (the re-imports) run only in shadow.
- **In write mode:**
  - its `mutates` actions, exports and AI calls work;
  - the forward bridge stops offering its `replaces.actions` (`legacy.weight_log` and so on);
  - the assistant answers its area from core (`areas[<widget>] = 'core'`).
- **Switching:** `cli plugins mode <id> shadow|write` sets the mode and the assistant's area together. Restart the shell afterwards. Rollback is the same command with `shadow`.
- This one switch replaces the cutover template's separate steps for writes, exports, bridged actions and the assistant's area. Usage keeps its fixed `NOT_BRIDGED` entry.

**Exports: one-way, in v0.1's formats**

- The owner profile gets `exportFolders`: at most four absolute folders, edited on the Settings page.
  - When it isn't set, the default is v0.1's rule without a hard-coded path: `<home>\Documents`, plus `%OneDrive%` when that is set, exists and doesn't already contain Documents.
- `ctx.exports.write(path, data)` writes `<folder>\<plugin name>\<path>` in each folder:
  - atomically (`.tmp`, then rename), keeping the previous copy as `.bak`;
  - skipping a file whose bytes haven't changed;
  - refusing absolute paths and `..`.
  - It returns a result per folder; one failing folder doesn't stop the others. Logs name folders by index, never by path.
- `ctx.exports.read(path)` reads `<first folder>\<plugin name>\<path>`, in either mode.
  - In shadow, that file is v0.1's own (`Documents\Weight\weight-log.csv`). After the cutover, it's the plugin's export. The plugin reads its import from the same place it exports to.
- **Exports are one-way.** After the cutover, the files are rewritten from the database; edits made to them by hand are not read back. The `.bak` keeps the copy before each write.
- **v0.1's formats, byte for byte.** A plugin that replaces a widget exports exactly the files v0.1 wrote, so v0.1 can read them again: a rollback is the mode switch plus starting v0.1's widget, with no converter. This means the plugin keeps whatever it needs to reproduce v0.1's bytes, such as a timestamp's original text.
- v0.1's `data\<widget>-backup\` mirrors are dropped: core's nightly database backups replace them.

**Parity**

- After each shadow import, a plugin that replaces a widget renders its export in memory and compares it with v0.1's file, byte for byte.
- It reports `match`, `differs` (with up to 20 differing dates, never values) or `missing` in its dashboard or status action. Its widget shows the result in its footer, and the core log records counts only.
- One clean result on the real home is the parity check the cutover template asks for.

## Consequences

- **Easier:**
  - A cutover is one command and a restart, and so is a rollback. No new build has to be installed at the switch.
  - Core, not each plugin, keeps a shadow plugin from writing, exporting or spending.
  - The parity check is always running during shadow, so it costs no extra work at cutover time.
  - Meal and Physique (M5, M6) reuse the same pieces.
- **Harder:**
  - Matching v0.1's bytes constrains each plugin's tables: they keep v0.1's original texts where v0.1's own writers disagree on a format.
  - A mode change needs a shell restart.
  - Hand edits to the Documents copies are lost after the cutover. They were the source of truth before; they are now a copy.
- **Watch:**
  - `ctx.db` can reach any table. Review plugin queries for that, until sandboxed plugins arrive.
  - The export folders are personal paths: they must never be logged.
- **Revisit:**
  - if a plugin needs its mode to change without a restart;
  - when a plugin no longer has to match v0.1, after M8: its exports can then move to a cleaner format.

## Alternatives considered

- **A SQLite file per plugin.** This would isolate plugins, but lose the single backup, the single migration runner and later cross-plugin queries.
- **A key-value store instead of tables.** Simpler to sandbox, but Weight and Gratitude need date-range queries.
- **Each plugin checks its own mode.** Less core code, but every plugin would have to remember to refuse writes, exports and AI calls in shadow. One miss means two writers on the same file.
- **Exports in a new, cleaner format.** A rollback would then need a converter back into v0.1's format, and v0.1 couldn't read the copies during the 7-day rollback window.
- **Two-way sync with the Documents files.** This keeps hand edits, but brings back two writers and their conflicts, which is what the cutover is meant to end.
