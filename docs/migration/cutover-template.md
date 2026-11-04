# Cutover checklist: `<plugin>`

Copy this into the cutover PR description and tick every box. The rules are in [ADR-0002](../adr/0002-strangler-migration.md).

## Before

- [ ] `node scripts/check-plugins.mjs` and `pnpm check` are green.
- [ ] The importer is idempotent: running it twice on the same legacy files changes nothing (a test proves it).
- [ ] Shadow mode has run, and the parity report shows no differences (or each one is explained and accepted). How long it runs is the owner's call. With one user, one parity check that covers a day rollover is enough when the owner agrees. Record the checks, with their dates, here.
- [ ] Single-owner resources are listed (tokens, ports, pipes, hotkeys, pollers, file writers), with how each is handed over:
  - …
- [ ] The legacy files are zipped to `archive/cutover-<plugin>-<date>.zip` (gitignored), and the core database is backed up.
- [ ] `docs/migration/status.md` says **Shadow**.

## Switch

1. [ ] Stop the legacy widget so it stays stopped (`POST /api/widgets/<key>/stop` on the legacy hub, which persists the choice).
2. [ ] Run the final import. Record the counts per table and compare them with the legacy files. Bring the widget's place and lock over too: `cli layout import-legacy <plugin>` (with `WIDGETBUTLER_LEGACY_ROOT` set), then restart the shell.
3. [ ] Set the plugin's mode to `write`.
4. [ ] Rotating tokens: import into core secrets, then rename the legacy token file to `*.migrated`.
5. [ ] Switch on the export to Documents/OneDrive, if the plugin replaces Documents files.
6. [ ] Replace the plugin's `legacy.*` proxy actions with its native actions: add the v0.1 names to `NOT_BRIDGED` in `apps/core/src/legacy/bridge.ts`, and install a build that has it.
7. [ ] Move the plugin's area to core in the assistant (the Assistant tab's "Answered by"), and its Telegram command, if it has one, into core.

## Verify

- [ ] The widget is in the right place on the right monitor. It's not in Alt+Tab, Task View or the taskbar, and it stays below other windows.
- [ ] Every action works over HTTP, and over Telegram once M3 is done. Each one checked: …
- [ ] Alerts fire, if the plugin has any.
- [ ] The next day, a check that doesn't hold up the merge: no errors in the core log, the data is fresh, the exported files are updating. Note the result on the merged PR.
- [ ] Memory measured against the last figure in ADR-0010.

## Rollback (allowed for 7 days after the switch)

1. Set the plugin back to read-only.
2. Export the core data back into the legacy file format.
3. Restore the `*.migrated` token file.
4. Start the legacy widget (`POST /api/widgets/<key>/start`).

## After

- [ ] `docs/migration/status.md` says **Cut over**, with the date and the date rollback ends.
- [ ] AGENTS.md and the plugin's skill are updated, and the legacy `<key>-widget` skill is marked retired.
- [ ] Once rollback has ended, a follow-up PR deletes the legacy widget folder (status **Retired**).
