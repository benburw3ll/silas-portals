# usage

How much is left of the Claude and Codex plan limits, and of the Claude API budget. It began as a port of v0.1's usage widget and gives the same numbers.

**Status:** cut over on 2026-11-03 (`docs/migration/status.md`); v0.1 is retired (M8).

| Section    | Source                                                                                                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex      | The last `rate_limits` line of the newest of the 10 latest session logs in `$CODEX_HOME\sessions` (default `~\.codex\sessions`). Files are read from the end, so large logs stay cheap. |
| Claude     | `claude-limits.json` in the data home (`ctx.dataHome`), written by the Claude statusline script (below). Stale after 6 h.                                                               |
| Claude API | `ctx.ai.usage()`: spend against the home's caps from core's ledger, and a warning past 80% of the daily or monthly cap. With no total cap (the default) the total is a plain number.    |

- **`usage.status`** (action, also a Claude tool) returns all three. A job, **`usage.refresh`**, sends **`usage.updated`** every minute; it is retained, so a new window gets the latest at once.
- **`usage.windowReset`** (a named event, ADR-0026; not retained): a Claude or Codex plan window has reset, so the whole window is free again. `{ tool, window, at }`: `claude` or `codex`, `fiveHour` or `weekly`, and the reset time. The minute job sends it once, within a minute of the reset, for a reset time it saw while it was still ahead; a reset while core was stopped isn't announced.
- **`/usage`** in Telegram shows the Claude API spend against the caps, and today's callers, without asking the assistant. It replaces v0.1's `/usage` (M8).
- **Like v0.1:**
  - a window whose reset time has passed counts as unused;
  - percentages round halves to even, as PowerShell does;
  - the widget counts down to the reset while a window is used up, and shows reset times in the owner's time zone.
- **Differs from v0.1:** the API budget keeps one decimal (94.5%), as v0.1's code intends. v0.1 showed 95% because PowerShell picks the integer overload of `[math]::Max(0, …)`.

## The widget

A block per account and one for the AI caps, in the glass family's surface and tones only (no brand colours):

- **Codex** and **Claude:** a heading row with a dot in the tone of the lower of the two windows (good from 50% left, a warning below 50, bad below 20), then two bars, "5-hour window" and "Weekly", each with "N% left" on the right and a reset line under it: "Resets at 11:30 PM" (or "Resets Mon 9:00 AM" on another day), "Locked, unlocks in 2h 05m 03s" while a used-up window waits, "Unlocked" once its reset has passed. When the Claude limits file is stale, the Claude block's heading carries a "Stale" chip.
- **AI budget:** one bar of what is left under the home's caps, with today's and this month's spend against them, the warning past the warn percentage and the cap reached. The caps are always in the body.
- **One-line words** (`compact`, #295; nothing draws them since ADR-0039, when the rail's `line` glance took that place): Claude's 5-hour window left, such as "34%", with the dot in the bar's tone, and "Resets 10:15 PM"; "--" and "No data yet" without that window, "--" and "Offline" without core.

## The Claude limits writer

Only Claude Code and the Claude desktop app know the plan limits, so a small script outside core saves them: `apps/core/src/tools/claude-statusline.ts`, shipped in the install as `core\claude-statusline.mjs`. It imports only Node, so it adds nothing to core's startup, and it finds the data home as core does (`SILAS_HOME`, else `%LOCALAPPDATA%\SilasPortals`). It writes the file through a temporary file and a rename.

- **Claude Code's statusline** (terminal sessions; `statusLine` in Claude Code's `settings.json`): `node.exe core\claude-statusline.mjs` with the install's own Node. It saves `rate_limits` from Claude Code's status JSON, keeping a window it lacks from the last save, and prints `Model · ctx 41% · 5h 12% · wk 30%`.
- **The desktop app's hourly scheduled task:** pipe its `get_usage` result (the whole result or just `plan`) into `node.exe core\claude-statusline.mjs --save`, or pass it as the argument after `--save`. It exits 1 when the app has no plan limits to give.
