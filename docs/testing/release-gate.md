# The two release gates

There is no testing week. Every build the owner installs goes into daily use, and testing is that use, every day, from 2026-11-16 on (the owner's word of 2026-11-22). v1 is what the owner uses every day, and the fixes that use turns up. Two gates frame it. Each line is something a person or a script can check and answer yes or no to; a gate passes when every line is a yes or carries a written exception. An outcome is done when the owner has used it, not when its PRs merged.

## Gate 1: every build that goes into daily use

The session that stages a build from `main` runs this list before it installs (AGENTS.md, "Data, secrets and the real machine"). The boxes are a checklist for each build: tick them in the run's report, not here.

**The experiences that must work** (on a dev home with the fake clients before the build is staged; on the real machine in the owner's daily use once installed):

- [ ] Silas answers a plain question on Telegram in a few seconds on the small model, and says when it is back after a restart (N1).
- [ ] A photo and a voice note reach Silas or a portal's claim; answers appear as they are written (N4; voice needs the owner's transcription key).
- [ ] `/rules` lists the standing rules, and the owner can add, change, switch and delete one by asking Silas, with a preview and a confirmation for a change or a delete (N5).
- [ ] `/automations` lists every automation with its switch and last run; the owner can switch one by asking Silas, and switching on one that can't run answers with the reason (#159, N5).
- [ ] The doorbell-after-dark automation runs with no AI call once the room, the location and `may.hue.lightFor=auto` are set, and its run log shows why it ran or skipped (O4).
- [ ] A question that needs three portals is answered from tool results on the small model (N3, #207).
- [ ] Every portal reports `ready` or `needs-setup` with the step, and an empty home boots healthy (`empty-home.test.ts`).

**The build:**

- [ ] The build is staged from `main` (`pnpm desktop build`, or the worker's `build.sh`), and its one-line install is written in the report: `& "<stage>\install.cmd"`.
- [ ] `pnpm check` and the desktop self-test pass on that commit; the CI gate "pnpm check" is green.
- [ ] The install's rollback is known: `install.cmd --rollback`, and whether the build carries a migration (then there is no rollback once started, and a `premigrate` snapshot is taken).

**Security checks** (each box is green, or carries a waiver written under it: the finding, why it is safe until then, and an end date; a dependency advisory that isn't fixed on the spot gets an issue from `.github/ISSUE_TEMPLATE/security.md`, and its waiver goes there, or in a private draft advisory when it is reachable):

- [ ] `pnpm audit --prod` and `cargo deny check advisories` are clean, or each finding is waived. The Rust half is CI's job "cargo deny advisories" (config in `apps/desktop/src-tauri/deny.toml`, checked for the Windows target only). It is part of the "pnpm check" gate and runs on every push to `main`, so it is green on the build's commit.
- [ ] gitleaks is clean over the full history: CI's job "gitleaks (full history)" (`secrets` in `.github/workflows/ci.yml`) is green on the build's commit.
- [ ] The log-redaction test is green: fake secrets, chat text and health values seeded into a run leave nothing in `core.log` (`apps/core/test/log-redaction.test.ts`, #298).
- [ ] The route-walk test is green: every `/v1` route but `/v1/health` answers 401 without a token and 403 with the wrong scope (`apps/core/test/route-walk.test.ts`, #312; `http.test.ts` covers the Host guard, `auth.test.ts` the token routes).
- [ ] The staged build holds no `dev-master.key` and no source maps: `Get-ChildItem -Recurse -Force "<stage>" -Include *.map, dev-master*.key` lists nothing.
- [ ] A backup round-trip on a dev home (`SILAS_HOME` set to it, never the real one): `pnpm silas backup now`, then `pnpm silas backup verify <snapshot>` passes. A file with one byte changed and a wrong key are refused (`apps/core/test/backup.test.ts`, "the sealed format"), and a restore onto a second home passes the drill (`apps/core/test/restore.test.ts`, "the restore drill"), both in `pnpm check`.
- [ ] **On the owner's machine, after the install:** the installed `cli doctor` shows disk encryption on, the recovery-key check passed, and Telegram answering one chat. The disk-encryption line is its "Disk encryption" (#296); the recovery-key line turns ✓ only after a passed `recovery-key check` (`docs/backups.md`).
- [ ] The security items of the 2026-11-07 review that are v1 are merged or carry a written exception (the `security` label).

## Set up once on the real machine

Nobody but the owner can do these. They are done once, not per build; a tick carries the date it was seen done.

- [x] A staged build installed with its one line (`docs/install.md`): in daily use since 2026-11-16.
- [x] A backup folder set and the first backup verified; the recovery key exported on a terminal and `recovery-key check` passed (2026-11-07).
- [x] Disk encryption on: the installed `cli doctor` reads "BitLocker on" (2026-11-22).
- [ ] Reboot once and see the hub come back with no one logged in (#77, which waits on the owner's administrator test).
- [ ] Set the location; `masters set <portal> may.<action>=auto` for the automations wanted; register the WHOOP callback.

**Known limits of v1:**

- Silas does not talk first beyond the nudges the owner switched on (O14). The weekly brief (#147) waits on the owner's go, and long-term memory is v1.1.
- The low-budget mode, spend by feature and MCP wait on the owner's word (O3).
- The hub does not come back after a restart until someone logs in (#77).
- The Mac, the phone's dashboard, themes and the relay are later.

## Gate 2: out to the v1 release

**Bug severity rules** (every bug from daily use gets one, with the `bug` label):

| Severity | Meaning                                                                                     | Rule                                                          |
| -------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| S1       | Data loss, a secret exposed, a write the owner didn't allow, the hub down with no way back  | Fixed before the release, with a regression test              |
| S2       | A promised experience doesn't work (a gate 1 line), or an automation runs when it shouldn't | Fixed before the release                                      |
| S3       | Wrong or missing information, a layout fault, a slow answer                                 | Fixed before the release or moved to v1.1 with the owner's OK |
| S4       | Polish                                                                                      | v1.1                                                          |

**Regression checks** (run on the release commit):

- [ ] `pnpm check`, the e2e smoke test, the desktop self-test and `docs/testing/desktop-checklist.md` by hand.
- [ ] O22: the console's acceptance table (`docs/design/desktop-console.md`, section 12) passes with ten and twenty portals (#703), with a Results entry for the release commit.
- [ ] Every S1 and S2 bug has a test that fails on the old code.
- [ ] The backup round-trip, the log-redaction test, the route-walk test (every `/v1` route answers 401 without a token and 403 without its scope or with a bad Host) and `pnpm audit --prod` are green.
- [ ] A staged build installs on a dev home from the previous release's data (migrations forward), and `cli doctor` shows no ✗.

**What the owner must have used successfully** (an outcome isn't done just because its PRs merged):

- [ ] N1–N4: a week of Telegram use from the phone with no silent stop; a photo and a voice note understood.
- [ ] N5 and #293 (now in O29): a rule and an automation each made, changed, switched and deleted by asking Silas; one proposal from Silas approved or rejected in the inbox.
- [ ] O2: a first real backup verified, the recovery key checked, one reboot survived.
- [ ] O4: the doorbell-after-dark automation seen to run on the real doorbell.
- [ ] O3's built part: Silas on the small model within the daily cap; the owner has said whether the remaining O3 pieces start.
- [ ] O22: the console used for a few days on the real machine (["The owner's checklist"](desktop-checklist.md#the-owners-checklist-on-the-real-machine-after-the-install) in the desktop checklist): the strip, the rail, a body in the pane, the bodies kept open back after a restart, the hub's desktop table.
- [ ] O19: a rule set on one bulb, approved, and seen red once.
- [ ] O21: a weigh-in and a check-in by message, one appearance check answered.
- [ ] O23: photos sent with no caption found in the gallery and the folder, one deleted from both.
- [ ] O43: one Fresh item sent from the phone as "<item> x1" lands in the Amazon Fresh cart with nobody at the PC, and Silas's second message says what the cart holds ([the Amazon cart from away](amazon-cart.md)).

**Release:** the staged build of the release commit, its install line, the rollback note, and the list of S3 bugs moved to v1.1, all in the release report.
