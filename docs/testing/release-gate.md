# The two release gates

v1 is the candidate the owner tests hands-on for about a week, then the fixes that week turns up. Two gates frame it. Each line is something a person or a script can check and answer yes or no to; a gate passes when every line is a yes or carries a written exception. An outcome is done when the owner has used it, not when its PRs merged.

## Gate 1: into the testing week

**The experiences that must work** (on a dev home with the fake clients before the build is staged; on the real machine by the owner once installed):

- [ ] Silas answers a plain question on Telegram in a few seconds on the small model, and says when it is back after a restart (N1).
- [ ] A photo and a voice note reach Silas or a portal's claim; answers appear as they are written; nothing buzzes in quiet hours (N4; voice needs the owner's transcription key).
- [ ] `/rules` lists the standing rules, and the owner can add, change, switch and delete one by asking Silas, with a preview and a confirmation for a change or a delete (N5).
- [ ] `/automations` lists every automation with its switch and last run; the owner can switch one by asking Silas, and switching on one that can't run answers with the reason (#159, N5).
- [ ] The doorbell-after-dark automation runs with no AI call once the room, the location and `may.hue.lightFor=auto` are set, and its run log shows why it ran or skipped (O4).
- [ ] A question that needs three portals is answered from tool results on the small model (N3, #207).
- [ ] Every portal reports `ready` or `needs-setup` with the step, and an empty home boots healthy (`empty-home.test.ts`).

**The build:**

- [ ] A fresh build is staged from the `main` this gate ends at (`pnpm desktop build`, or the worker's `build.sh`), and its one-line install is written in the report: `& "<stage>\install.cmd"`.
- [ ] `pnpm check` and the desktop self-test pass on that commit; the CI gate "pnpm check" is green.
- [ ] The install's rollback is known: `install.cmd --rollback`, and whether the build carries a migration (then there is no rollback once started, and a `premigrate` snapshot is taken).

**Backup, recovery and security checks:**

- [ ] On a dev home, a backup round-trip passes `backup verify`, refuses a file with one byte changed, and a restore to a second home passes the drill.
- [ ] The log-redaction test is green: fake secrets, chat text and health values seeded into a run leave nothing in `core.log`.
- [ ] `pnpm audit --prod` shows no high or critical finding without a written waiver; gitleaks is clean over the history and the bundle holds no `dev-master.key` and no source maps.
- [ ] The security items of the 2026-11-07 review that are v1 are merged or carry a written exception (the `security` label in N5).

**The owner's first steps** (nobody else can do these; the week starts when they are done):

- [ ] Install the staged build (`release-1628b8b` first if nothing after the rebrand build was ever installed; migrations from `release-8318c6b` on mean no rollback).
- [ ] Set a backup folder and take the first backup; export the recovery key on a terminal and pass `recovery-key check`.
- [ ] `cli doctor` shows disk encryption on, the recovery-key check passed, and Telegram answering one chat.
- [ ] Reboot once and see the hub come back (#77's check).
- [ ] Set the location; `masters set <portal> may.<action>=auto` for the automations wanted; register the WHOOP callback; free Win+Shift+W.

**Known limits that are acceptable for the week:**

- Silas does not talk first (no nudges, no briefs) and has no long-term memory: v1.1.
- The low-budget mode, spend by feature and MCP wait for a few days of use (O3).
- Widgets are full size until the compact view lands (N5, during the week).
- The Mac, the phone's dashboard, themes and the relay are later.

## Gate 2: out to the v1 release

**Bug severity rules** (every bug from the week gets one, with the `bug` label):

| Severity | Meaning                                                                                     | Rule                                                          |
| -------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| S1       | Data loss, a secret exposed, a write the owner didn't allow, the hub down with no way back  | Fixed before the release, with a regression test              |
| S2       | A promised experience doesn't work (a gate 1 line), or an automation runs when it shouldn't | Fixed before the release                                      |
| S3       | Wrong or missing information, a layout fault, a slow answer                                 | Fixed before the release or moved to v1.1 with the owner's OK |
| S4       | Polish                                                                                      | v1.1                                                          |

**Regression checks** (run on the release commit):

- [ ] `pnpm check`, the e2e smoke test, the desktop self-test and `docs/testing/desktop-checklist.md` by hand.
- [ ] Every S1 and S2 bug has a test that fails on the old code.
- [ ] The backup round-trip, the log-redaction test, the route-walk test (every `/v1` route answers 401 without a token and 403 without its scope or with a bad Host) and `pnpm audit --prod` are green.
- [ ] A staged build installs on a dev home from the previous release's data (migrations forward), and `cli doctor` shows no ✗.

**What the owner must have used successfully** (an outcome isn't done just because its PRs merged):

- [ ] N1–N4: a week of Telegram use from the phone with no silent stop; a photo and a voice note understood.
- [ ] N5: a rule and an automation each made, changed, switched and deleted by asking Silas; one proposal from Silas approved or rejected in the inbox; the widgets left where they were put.
- [ ] O2: a first real backup verified, the recovery key checked, one reboot survived.
- [ ] O4: the doorbell-after-dark automation seen to run on the real doorbell.
- [ ] O3's built part: Silas on the small model within the daily cap; the owner has said whether the remaining O3 pieces start.

**Release:** the staged build of the release commit, its install line, the rollback note, and the list of S3 bugs moved to v1.1, all in the release report.
