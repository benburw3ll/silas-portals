# 0018. The product is Silas Portals

- Status: Accepted; "portal" redefined by [0022](0022-silas-one-assistant-many-doors.md)
- Date: 2026-11-05
- Deciders: Benny, drafted by Claude

## Context

The product was named WidgetButler after its first form: PowerShell widgets on the desktop, with a Telegram bot that could reach them. Since M8 it is one platform with several ways in: desktop widgets, the hub window, Telegram, and later a phone, a web chat and MCP (the post-rebuild outcomes O1 to O8). "Widget" describes only one of those, and "butler" names the assistant only in passing. The owner chose new names.

ADR-0007 fixed the product name, the app identifier and the data home's folder, and said the identifier should never change after the first install, because autostart, single-instance, Credential Manager and the data home all key off these names. ADR-0004 named the Credential Manager service. One install exists, and it holds real data and secrets, so a rename has to carry that install over without losing anything.

The trap is the master key (ADR-0004). Its Credential Manager entry is the service plus an account derived from the data home's path: `master-key-` and the first 16 hex characters of sha256 of the lowercased path. A new home path is a new account. `loadOrCreateKey()` finds nothing there and silently makes a new key, and every stored secret becomes unreadable.

## Decision

**Names.**

- **Silas Portals** is the product.
- **Silas** is the assistant's default name. The owner can change it and give it a voice in the hub's Assistant page (issue #125); Telegram's bot profile follows those settings.
- A **portal** is any way in: a desktop widget, the hub window, Telegram, the phone, a web chat, MCP.

**Identifiers.** Each one changes once, in one PR (issue #128):

| Thing                                    | Before                                                     | After                                                      |
| ---------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------- |
| Product, assistant                       | WidgetButler                                               | Silas Portals; Silas                                       |
| Package scope, root package, Cargo crate | `@widgetbutler/*`, `widgetbutler`, `widgetbutler`          | `@silas/*`, `silas-portals`, `silas-portals`               |
| Environment variables                    | `WIDGETBUTLER_*`                                           | `SILAS_*`                                                  |
| Tauri product name, identifier           | WidgetButler, `com.widgetbutler.app`                       | Silas Portals, `com.silasportals.app`                      |
| Shipped exe, install folder              | `WidgetButler.exe`, `%LOCALAPPDATA%\Programs\WidgetButler` | `SilasPortals.exe`, `%LOCALAPPDATA%\Programs\SilasPortals` |
| Data home, database                      | `%LOCALAPPDATA%\WidgetButler`, `widgetbutler.db`           | `%LOCALAPPDATA%\SilasPortals`, `silas-portals.db`          |
| Database backups                         | `widgetbutler-<stamp>-<kind>.db`                           | `silas-portals-<stamp>-<kind>.db`                          |
| Credential Manager service               | `WidgetButler`                                             | `SilasPortals`                                             |
| Autostart (Run value)                    | `WidgetButler`                                             | `Silas Portals`                                            |
| Event socket subprotocol                 | `widgetbutler.v1`                                          | `silas.v1`                                                 |
| Cargo target folder                      | `%LOCALAPPDATA%\cargo-target\widgetbutler`                 | `%LOCALAPPDATA%\cargo-target\silas-portals`                |
| Command line                             | `pnpm --filter <core> cli`                                 | the same, plus `pnpm silas` at the root                    |
| Repository                               | `benburw3ll/widgetbutler`                                  | `benburw3ll/silas-portals` (GitHub redirects)              |

The event socket's subprotocol changes with the rest because core and the UI ship in the same build.

**Kept on purpose.** These prefixes are invisible to the owner, and renaming them would break live data for no gain:

- `wb_` on API tokens: tokens already issued keep working.
- `wb:` on Telegram button data: buttons already sent in the chat keep working.
- `--wb-*` CSS tokens, until the design tokens are regenerated (O4, issue #90).

**History is kept.** ADRs 0001 to 0017, `docs/migration/` and `docs/legacy/` describe what was true when they were written, so they keep the old name. `pnpm check` refuses the old name everywhere else (`scripts/check-old-name.ts`), except in the code that adopts an old install.

**The existing install is adopted once,** by both programs, so it works whichever starts first:

- **The shell** (`apps/desktop/src-tauri/src/legacy_home.rs`), before it opens its log:
  - On the default home only: if `%LOCALAPPDATA%\SilasPortals` doesn't exist and `%LOCALAPPDATA%\WidgetButler` does, it renames the folder. The database, logs, blobs, backups and the WebView2 profile move with it, on the same volume.
  - If the rename fails, because the old app still holds files open, it shows an error box asking to quit WidgetButler first, and exits. Nothing has moved.
  - If the old app's `WidgetButler` Run value exists, it turns "Start with Windows" on under the new name, then removes the old value.
- **Core** (`apps/core/src/ops/legacy-home.ts`), first in its start and in the CLI, before any key load:
  1. The same folder move, for when the CLI runs before the shell.
  2. If `silas-portals.db` is missing and `widgetbutler.db` exists, it renames the `-wal`, `-shm` and `-journal` files first and the database last, with no connection open. A stop half way leaves the old name in charge, and the next run finishes. Backups take the new prefix, so retention still prunes them.
  3. If the new Credential Manager entry (`SilasPortals`, account of the new home) is missing, it reads the old one (`WidgetButler`, account of the old default home, then of this home). It checks that the old key opens a stored secret, writes it to the new entry, reads it back, and opens the secret again with what it read.
  - **It never deletes the old entry,** which stays as the rollback.
  - **It never makes a new key over existing secrets.** If secrets exist and no stored key opens them, core refuses to start and says why.
- **The log** records each step that did something, with ids and counts only: `rename migration: data home folder moved` (the shell's log when the shell moved it), `rename migration: database renamed`, `rename migration: backups renamed`, `rename migration: master key copied and proven`, and `rename migration: start with Windows carried over`.

This supersedes ADR-0007's names (product, identifier, default home, variables) and ADR-0004's service name. Their other decisions stand.

**Note, 2026-12-17 (#1502):** the shell's half ran on the one install there was and has been removed: `legacy_home.rs` and its Run-list helper are gone, and the shell no longer moves a folder or carries "Start with Windows" over. Core's half (`apps/core/src/ops/legacy-home.ts`, the folder move, the database rename and the master key copy) stays.

## Consequences

- One name everywhere the owner looks: windows, tray, Task Manager, Explorer, Startup apps, Credential Manager and the bot.
- The install moves without a manual step, and a rollback needs only the old build: the old home snapshot, the old exe and the old key entry are all left as they were.
- A dev or test home keeps its path. Only its database file is renamed, and a keyring-backed test home copies its key to the new service under the same account.
- The old Credential Manager entry stays until someone removes it by hand, after the rollback window.
- The Telegram bot's @username can only change in BotFather; its name, descriptions and commands come from the assistant's settings.
- Old links to the repository keep working through GitHub's redirect.
- Revisit if a second install ever needs adopting from somewhere other than the default home: the folder move only handles the default one.

## Alternatives considered

- **Rename only what the owner reads, and keep every identifier:** the old name would stay in the exe, the data folder, Task Manager, Startup apps and Credential Manager, which the owner sees too, and every new piece of code would have to choose between the names.
- **Keep the old Credential Manager entry as the key's home:** the account is derived from the home's path, so this needs a special case in the key provider for as long as the install lives. A one-time copy that is proven and leaves the old entry in place is simpler, and it is reversible.
- **Copy the data home instead of moving it:** it doubles the disk use, and the WebView2 profile and blobs would leave two homes that could drift apart. A rename on the same volume is atomic.
- **Rename the wire prefixes too (`wb_`, `wb:`):** it breaks issued tokens and sent buttons, and nobody sees them.
