# 0007. Data home, app identity, legacy root

- Status: Accepted; names superseded by [0018](0018-the-product-is-silas-portals.md)
- Date: 2026-11-01
- Deciders: Benny

> **Since M8 (2026-11-05):** v0.1 is retired. The legacy root is gone: `WIDGETBUTLER_LEGACY_ROOT`, `legacyRoot` and `legacyHub` are no longer read, and core neither imports from nor writes into v0.1's files. The identity and data home decisions stand.

## Context

v0.1 hard-codes `<user folder>\widgetbutler`, `<user folder>\Documents` and a time zone in many places. The repo checkout doubles as the install folder, and `data\` and `secrets\` live inside it. Parallel Claude sessions in separate worktrees need data that is isolated from the owner's real data. The app identifier and data folder are effectively permanent once an installed build exists: autostart, updater, signing and Credential Manager entries all key off them.

## Decision

- **Identity:**
  - Product name **WidgetButler**.
  - App identifier `com.widgetbutler.app`. It can be changed until the M2 shell work starts, and never after the first install.
- **Data home** holds the database, logs, blobs, backups and `core.json` (the port and pid of the running core).
  - Default: `%LOCALAPPDATA%\WidgetButler`.
  - Override with the environment variable `WIDGETBUTLER_HOME`. Every dev and test run sets it, normally to `<worktree>\.dev-home`, so it never touches the real home.
- **Nothing user-specific in code.**
  - The owner's name, timezone, units, Documents export folders and the "about me" text the AI may use all come from the owner profile and settings in the database.
  - Tests set them explicitly.
- **Legacy root** (the v0.1 checkout, whose `data\`, `secrets\` and Documents files hold today's state) comes from `WIDGETBUTLER_LEGACY_ROOT` or a setting, with no default in code. Without it, importers and the forward bridge are off.
- **Core never writes legacy files**, with three exceptions:
  - the shared AI ledger (ADR-0008);
  - renaming a migrated token file to `*.migrated` at cutover;
  - the plugin's Documents export after cutover (ADR-0003).

## Consequences

- The same build works for any Windows user, and worktrees can't damage real data.
- The owner's environment needs `WIDGETBUTLER_LEGACY_ROOT=<user folder>\widgetbutler` until M8.

## Alternatives considered

- **Keep data inside the checkout:** couples the install to the source tree, breaks for anyone else, and is unsafe with worktrees.
- **`%APPDATA%` (roaming):** a database and logs shouldn't roam between machines.
