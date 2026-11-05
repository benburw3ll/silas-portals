# Rebrand cutover: WidgetButler becomes Silas Portals (2026-11-05)

The owner's PC moved from the WidgetButler install to Silas Portals on 2026-11-05, right after the rename merged. The decision and the names are in [ADR-0018](../adr/0018-the-product-is-silas-portals.md). The pieces:

- #164: the ADR.
- #165: the rename, and the one-time migration of an existing install.
- #166: Silas, the assistant's name and voice.
- #167: the mark, the app icon and the README art.

The repo moved from `widgetbutler` to `silas-portals` the same morning, and GitHub redirects the old URLs.

## What ran

Every write ran in the owner's terminal. Read-only checks ran from the session.

1. **Built** `main` at #167 in a clean worktree with `pnpm desktop build`. Out came `SilasPortals.exe`, `core\` and `node.exe`.
2. **Backed up** the live database online, with an integrity check. 33 tables, integrity ok.
3. **Stopped** `WidgetButler.exe`, then checked that its core had exited too.
4. **Snapshot:** copied the whole data home to `%LOCALAPPDATA%\WidgetButler.pre-rebrand-20261105` (86 MB).
5. **Old install:** renamed `%LOCALAPPDATA%\Programs\WidgetButler` to `WidgetButler.prev-20261105-rebrand`.
6. **New install:** copied the build to `%LOCALAPPDATA%\Programs\SilasPortals`, then started `SilasPortals.exe`.
7. **Migration.** The new build did it by itself, in this order:
   - The shell moved the data home folder.
   - The shell carried "Start with Windows" over to the new Run value, `Silas Portals`, and removed the old one.
   - Core renamed the database with its `-wal` and `-shm` (3 files).
   - Core renamed 15 backups to the new prefix.
   - Core copied the master key to its new Credential Manager entry and proved it on a stored secret.
8. **Updated** Claude Code's `statusLine` command to the new install's `core\claude-statusline.mjs`.
9. **Bot profile:** ran `cli telegram profile`, which set the name, the descriptions and the command menu. No message went to the chat.

The Run value wasn't removed by hand. The shell carries it over only while the old value still exists.

## Checks

- **Data home:** `%LOCALAPPDATA%\SilasPortals\silas-portals.db` exists, and `%LOCALAPPDATA%\WidgetButler` is gone.
- **Logs:**
  - The shell log has `rename migration: data home folder moved` and `start with Windows carried over`.
  - The core log has `database renamed`, `backups renamed` and `master key copied and proven`.
  - Since the start, core has logged no errors.
- **`cli doctor`:** all good.
  - The master key is in Credential Manager, and all 7 stored secrets are readable.
  - 9 plugins and 60 actions are loaded, and 16 migrations are applied.
  - Telegram is on, answering one chat.
- **Windows:** the same 9 widgets as before the switch, titled `Silas Portals: <plugin>`.
- **Credential Manager:** both entries exist. The `SilasPortals` one is in use; the `WidgetButler` one is untouched.
- **Bot:** named Silas, with "Silas, the assistant in Silas Portals." as its short description.

## Rollback (until 2026-11-12)

Nothing old was deleted, so a rollback is a rename back:

1. Quit Silas Portals from its tray.
2. Rename `%LOCALAPPDATA%\SilasPortals` to `SilasPortals.failed`.
3. Rename `%LOCALAPPDATA%\WidgetButler.pre-rebrand-20261105` to `WidgetButler`.
4. Rename `%LOCALAPPDATA%\Programs\WidgetButler.prev-20261105-rebrand` back to `WidgetButler`.
5. Turn the old Run value back on: `WidgetButler` → `%LOCALAPPDATA%\Programs\WidgetButler\WidgetButler.exe`. Remove `Silas Portals`.
6. Start `WidgetButler.exe`. It still finds its key under the old Credential Manager entry.

Anything written after the switch exists only in the new home. A rollback after the first day loses it unless that home's database is copied back first.

## Left for later

- **Clean-up after 2026-11-12:** delete the `WidgetButler.pre-rebrand-20261105` snapshot, the `.prev-20261105-rebrand` install and the old Credential Manager entry.
- **For the owner, in BotFather:** the bot's picture, and its @username, which only BotFather can change.
- **The checkout folder** keeps its old name until every session is closed. The steps are on #128.
- **Win+Shift+W** is still held by another app, as before the switch. The tray menu shows and hides the widgets.
