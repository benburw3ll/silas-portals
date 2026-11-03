# usage

How much is left of the Claude and Codex plan limits, and of the Claude API budget. It is a port of v0.1's usage widget (`widgets/usage/usage-widget.ps1`) and gives the same numbers.

**Status:** cut over on 2026-11-03 (`docs/migration/status.md`). v0.1's widget is stopped, and rollback is possible until 2026-11-10: start it again with `POST /api/widgets/usage/start` on v0.1's hub. This plugin writes nothing, so it can keep running, but it now sits in v0.1's place: drag one of them away.

| Section    | Source                                                                                                                                                                                       |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex      | The last `rate_limits` line of the newest of the 10 latest session logs in `$CODEX_HOME\sessions` (default `~\.codex\sessions`). Files are read from the end, so large logs stay cheap.      |
| Claude     | `data\claude-limits.json` in the v0.1 checkout, written by `shared\claude-limits-save.mjs` (desktop app task) and the Claude Code status line. Stale after 6 h. Empty without a legacy root. |
| Claude API | `ctx.ai.usage()`: spend against the caps from core's ledger, which counts v0.1's calls too while both run.                                                                                   |

- **`usage.status`** (action, also a Claude tool) returns all three. A job, **`usage.refresh`**, sends **`usage.updated`** every minute; it is retained, so a new window gets the latest at once.
- **Like v0.1:**
  - a window whose reset time has passed counts as unused;
  - percentages round halves to even, as PowerShell does;
  - the widget counts down to the reset while a window is used up, and shows reset times in the owner's time zone.
- **Differs from v0.1:** the API budget keeps one decimal (94.5%), as v0.1's code intends. v0.1 shows 95% because PowerShell picks the integer overload of `[math]::Max(0, …)`.
- **Later:** the Claude limits writer has to move to core before v0.1 is retired (M8), since the file lives in v0.1's `data` folder.
