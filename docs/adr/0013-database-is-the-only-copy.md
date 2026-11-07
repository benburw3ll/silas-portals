# 0013. The database is the only copy

- Status: Accepted; where the live database lives amended by [0029](0029-where-the-data-lives.md) (proposed)
- Date: 2026-11-04
- Deciders: Benny, drafted by Claude
- Supersedes: the export defaults in [ADR-0012](0012-plugin-data-modes-exports.md)

> **Since M8 (2026-11-05):** v0.1 is retired, so the shadow imports, `ctx.legacyDocuments` and the rollback (`cli plugins export`) are gone. The database stays the only copy.

## Context

ADR-0012 had plugins export readable copies of their data, in v0.1's formats, to Documents and to OneDrive whenever the owner hadn't chosen folders. That kept a rollback simple: v0.1 could read the copies again as they were.

After weight and gratitude were cut over (2026-11-04), the owner asked for their data to live in WidgetButler's database only, not in Documents.

## Decision

- **The database is the only copy by default.** The profile's `exportFolders` is `null` until the owner sets some, and `null` now means **no exports**. There is no Documents or OneDrive default any more, for any data home.
- **Exports stay possible, by choice:** a folder set on the Settings page gets readable copies as before (ADR-0012's `ctx.exports`: atomic, `.bak`, v0.1's formats).
- **Backups are the safety net:** core's nightly database backups (ADR-0003) replace the Documents copies.
- **Shadow imports read v0.1's files directly.** `ctx.legacyDocuments` is v0.1's Documents folder (`<home>\Documents`) while a legacy root is set, and `null` otherwise. Shadow imports and parity checks read from there, not through the export folders.
- **A rollback rebuilds v0.1's files once:** `cli plugins export <id> <folder>` runs the plugin's `<id>.export` job into the given folder, writing its data from the database in v0.1's formats. Then `cli plugins mode <id> shadow`, a shell restart and starting v0.1's widget, as before.
- A plugin that replaces a v0.1 widget keeps an `<id>.export` job for this.
- Everything else in ADR-0012 stands: the tables, the modes and the parity check.

## Consequences

- **Easier:** no personal data is written outside the data home unless the owner asks for it, and there are no second copies to keep in step.
- **Harder:**
  - A rollback needs the export step first: after the cutover, v0.1's files fall behind the database.
  - The owner can't open the journal or the weight log as files unless they set an export folder.
- **Watch:** v0.1's own copies, left in Documents from before the cutover, stay there untouched until the owner removes them or v0.1 is retired (M8).

## Alternatives considered

- **Exports into the data home** (`%LOCALAPPDATA%\WidgetButler\exports`): this keeps a ready rollback copy outside the database, but it's still a second copy of personal data, which the owner didn't want.
- **No export code at all:** a rollback would then need a converter written at the time, and owners who want readable copies would have none.
