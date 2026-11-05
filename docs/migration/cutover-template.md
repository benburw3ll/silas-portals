# Cutover checklist: `<plugin>`

> **Historical.** This was the checklist for moving a v0.1 widget to a plugin, used from M2 to M7. v0.1 was retired at M8 (2026-11-05), so it no longer applies, and several of the commands and switches it names are gone. It is kept as the record of how each port was done ([status.md](status.md)).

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
3. [ ] Set the plugin's mode to `write`: `cli plugins mode <plugin> write`, then restart the shell (ADR-0012). For a plugin whose manifest `replaces` the widget, this one switch also turns on its exports, stops bridging the v0.1 actions it replaces (step 6) and moves its area to core in the assistant (step 7).
4. [ ] Rotating tokens: import into core secrets, then rename the legacy token file to `*.migrated`.
5. [ ] The data now lives in core's database only (ADR-0013). If the owner set export folders, check that the copies there are updating.
6. [ ] Check that the plugin's `legacy.*` proxy actions are gone (write mode hides those its manifest `replaces`). A plugin without `replaces` needs its v0.1 names in `NOT_BRIDGED` in `apps/core/src/legacy/bridge.ts`, and a build that has it.
7. [ ] Check that the assistant answers the plugin's area from core (the Assistant tab's "Answered by"), and move its Telegram command, if it has one, into core.

## Verify

- [ ] The widget is in the right place on the right monitor. It's not in Alt+Tab, Task View or the taskbar, and it stays below other windows.
- [ ] Every action works over HTTP, and over Telegram once M3 is done. Each one checked: …
- [ ] Alerts fire, if the plugin has any.
- [ ] The next day, a check that doesn't hold up the merge: no errors in the core log, the data is fresh, the exported files are updating. Note the result on the merged PR.
- [ ] Memory measured against the last figure in ADR-0010.

## Rollback (allowed for 7 days after the switch)

1. Set the plugin back to read-only: `cli plugins mode <plugin> shadow`, then restart the shell.
2. Export the core data back into the legacy file format: `cli plugins export <plugin> <the folder v0.1 reads, such as Documents>` (ADR-0013). Do it before step 1's restart lets v0.1 write again.
3. Restore the `*.migrated` token file.
4. Start the legacy widget (`POST /api/widgets/<key>/start`).

## After

- [ ] `docs/migration/status.md` says **Cut over**, with the date and the date rollback ends.
- [ ] AGENTS.md and the plugin's skill are updated, and the legacy `<key>-widget` skill is marked retired.
- [ ] Once rollback has ended, a follow-up PR deletes the legacy widget folder (status **Retired**).
