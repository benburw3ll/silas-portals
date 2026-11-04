---
name: usage-widget
description: Retired 2026-11-03. v0.1's Usage desktop widget (Codex rate limits, Claude plan limits, Claude API spend), replaced by the new platform's plugins/usage (see its README). Use only for a rollback before 2026-11-10, or for the v0.1 pieces still live, which are claude-limits.json and its writers (the limits scheduled task and the statusline), and the hub's ai_usage bot tool and /usage command.
---

# Usage widget (retired)

> **Retired on 2026-11-03.** The new platform's `plugins/usage` replaced this widget (`docs/migration/status.md`). v0.1's hub keeps it stopped, and rollback is possible until 2026-11-10 (`POST /api/widgets/usage/start`). After that, the widget folder is deleted. Still live in v0.1 until later milestones: `data\claude-limits.json` and its writers, which the plugin reads, and `tools.mjs` (`ai_usage`, `/usage`) until Telegram moves to core.

Shows three things: Codex rate limits (read from local Codex session logs), the Claude plan's 5-hour and weekly limits, and the hub's Claude API spend against the caps in `hub\ai-config.json`. It's read-only: it never spends AI money itself.

General widget conventions are in `.claude/skills/create-widget/SKILL.md`.

## Files
- `widgets/usage/widget.json`: callers `["usage"]` (the token for `GET /ai/usage`, not for AI calls).
- `widgets/usage/usage-widget.ps1`: the window. `Get-Codex`, `Get-Claude` and `Get-Ai` read the three sources. Also has `-preview` and `-test` switches.
- `widgets/usage/tools.mjs`: `hUsage()` (the Telegram `/usage` text) and the `ai_usage` tool. That name predates the `<key>_` rule; it's allow-listed in `hub/check-widgets.mjs`, so don't rename it, or saved Bot-tab switches stop matching.
- `shared/claude-limits-save.mjs` and `shared/claude-statusline.mjs` write the Claude limits file (see Data).

## Data
- Codex: the newest `~\.codex\sessions\**\*.jsonl`, whose last `"primary":{` line has `payload.rate_limits.primary` / `.secondary` (`used_percent`, `resets_at` or `resets_in_seconds`).
- Claude plan limits: `data\claude-limits.json`, written hourly by the desktop app's scheduled task "Claude usage for widget" (`~\.claude\scheduled-tasks\claude-usage-widget`) through `shared\claude-limits-save.mjs`, and by the Claude Code statusline (`shared\claude-statusline.mjs`, terminal sessions only). The widget shows how old the file is.
- API spend: `GET http://127.0.0.1:8766/ai/usage` with the `usage` token from `secrets\hub-tokens.json`. That's the gateway's `spend()` over `data\ai-usage.jsonl` plus the old `data\xai-usage.jsonl`.

## Gotchas
- If the hub is down, the spend section can't load. That's expected, not a widget bug.
- A Codex window whose reset time has passed shows 0% (the log is stale until the next Codex session).
- The caps it shows come from the hub. Never change them here; `AGENTS.md` → "AI cost caps" applies.

## Check it
1. `node hub\check-widgets.mjs`
2. `powershell -NoProfile -STA -ExecutionPolicy Bypass -File widgets\usage\usage-widget.ps1 -preview`, then look at `data\usage-preview.png`.
3. `irm http://127.0.0.1:8766/ai/usage -Headers $H` (token setup in `AGENTS.md`) to compare against what the widget shows.
4. Restart: `/api/widgets/usage/restart`. Logs: `data\usage-crash.log`.
