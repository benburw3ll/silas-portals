# AGENTS.md - WidgetHub

Guidance for AI coding agents (and humans) working in this repo. `CLAUDE.md` points here.

## Layout
- `widgets\<name>\` - one folder per desktop widget (PowerShell/WPF): `usage`, `gratitude`, `physique`, `hue`, `meal`, `weight`, `ring`, `whoop`.
  - `widgets\ring\server.mjs` - Ring server (Node) on **127.0.0.1:8765**; the Ring widget talks to it.
  - `widgets\whoop\whoop-login.cmd` - one-time WHOOP OAuth login. Its callback port comes from `redirect_uri` (or `callback_port`) in `secrets\whoop-config.json`. Do not use 8765 (Ring); the planned callback is `http://localhost:8767/callback`.
- `hub\` - `hub.mjs` (main program on **127.0.0.1:8766**: Telegram bot, supervisor, show/hide API, AI gateway, control panel),
  `bot.mjs` (Telegram commands, widget table `WIDGETS`, and the per-widget AI tools `AI_TOOLS` that route plain-language messages), `supervisor.mjs` (launch/restart, named-pipe show/hide),
  `actions.mjs` (shared action registry used by the AI tools, Telegram, tray and panel), `ai\` (gateway, cost caps), `ai-config.json`, `panel\`, `tray\` (C# .NET 8 tray app).
- `shared\` - `paths.ps1` / `paths.mjs` (the single source of truth for every path), `widget-ipc.ps1` (pipe `\\.\pipe\widgethub-<name>`), `hub-client.ps1` (`Invoke-AiChat`), `layout-lib.ps1`, `lock-lib.ps1`.
- `docs\ARCHITECTURE.md`, `README.md`.

Always build paths from `shared\paths.*` (`$WH_DATA`, `$WH_SECRETS`, `P.DATA`...). Never hard-code the old `~\.usage-widgets`, `~\.whoop-widget`, `~\.ring-widget`, `~\.widgethub` folders, Desktop script paths, or `*.old-2026-11-01` folders.

## Data and secrets (gitignored - NEVER commit)
- `data\` - runtime state, logs, caches: `layout.json`, `ai-usage.jsonl` (AI cost log), `hub-state.json`, `meal-*.json`, `weight-backup\`, `ring\`, `whoop\`, `hub\` logs. `xai-usage.jsonl` is the old Grok-era log, still counted toward the caps. `claude-limits.json` (Claude plan 5-hour/weekly limits for the Usage widget) is written by `shared\claude-limits-save.mjs`, called hourly by the desktop app's scheduled task "Claude usage for widget" (`~\.claude\scheduled-tasks\claude-usage-widget`), and by `shared\claude-statusline.mjs`, the Claude Code `statusLine` command in `~\.claude\settings.json` (terminal sessions only; the desktop app doesn't run statuslines).
- `secrets\` - tokens/keys: `hub-tokens.json`, `telegram.json`, `anthropic.key` (Claude API key), `hue.json`, `ring-token.json`, `whoop-config.json`, `whoop-tokens.json`.
- `archive\` - old stuff.
- Gratitude / physique / weight personal logs live in Documents (`$WH_DOCS`).

**Hard rule:** never commit `data\`, `secrets\`, `archive\`, or any personal content (journal entries, weights, meal logs, photos, tokens, keys, chat IDs). Never print secret values in logs or output. Before committing, run `git status` and check the staged diff (see "Verify").

## AI (Claude)
The AI provider is Anthropic's Claude (moved from xAI Grok on 2026-11-01). All AI calls go through `hub\ai\gateway.mjs` (`POST /ai/chat`), which uses the `@anthropic-ai/sdk` package (`hub\node_modules`, run `npm install` in `hub\` after a fresh clone).
- Callers send an OpenAI-style chat body (`messages`, `response_format`, `image_url` parts, `tools`) and get `choices[0].message` back; the gateway translates to and from the Claude Messages API. PowerShell widgets call it with `Invoke-AiChat <caller> <jsonBody> <timeoutSec>` from `shared\hub-client.ps1`. There is no direct-to-API fallback.
- Model, effort and token limits per task (`chat`, `json`, `vision`) live in `hub\ai-config.json`; the model is `claude-sonnet-5-5`. Do not send `temperature`/`top_p`/`top_k` (the API rejects them). Refusal fallbacks are on (`"fallbacks": "default"`).
- The key is read from `secrets\anthropic.key` (falls back to the `ANTHROPIC_API_KEY` env var).

## AI cost caps
Caps in `hub\ai-config.json` -> `caps`: **$1/day** (`daily_usd`), **$5/month** (`monthly_usd`) and **$5 total** (`total_usd`), plus per-caller daily caps. Do not raise them or route around the gateway without Benny's explicit OK. Check spend with `GET /ai/usage`, Telegram `/usage`, or the Usage widget.

## Start / restart
- Login start: Startup shortcut `WidgetHub.lnk` -> `wscript hub\start-hub.vbs` -> `node hub\hub.mjs`. That is the only active Startup shortcut; the old per-widget `.lnk.disabled` files are only templates the supervisor launches through.
- Restart the hub (widgets keep running):
  ```powershell
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ? CommandLine -match 'hub\.mjs' | % { Stop-Process -Id $_.ProcessId -Force }
  Start-Process wscript.exe '"C:\Users\Ben\widgethub\hub\start-hub.vbs"'
  ```
- Widgets and Ring server (via the hub API; token = `cli` entry in `secrets\hub-tokens.json`):
  ```powershell
  $t=(gc secrets\hub-tokens.json -Raw|ConvertFrom-Json).cli; $H=@{Authorization="Bearer $t"}
  irm http://127.0.0.1:8766/api/widgets -Headers $H                                   # status + visibility
  irm http://127.0.0.1:8766/api/widgets/<name>/restart -Method Post -Headers $H       # name or 'all'; 'ringserver' = Ring server
  irm http://127.0.0.1:8766/api/widgets/<name>/show|hide|toggle -Method Post -Headers $H
  ```
  Telegram: `/restart <name>`, `/show [name]`, `/hide [name]`, `/status`. Tray: left-click or **Win+Shift+W** toggles all.

## Rebuild the tray app
```powershell
Get-Process WidgetHubTray -EA 0 | Stop-Process
dotnet publish hub\tray -c Release -o hub\tray\bin
```
The hub restarts `hub\tray\bin\WidgetHubTray.exe` within a minute (or start it yourself).

## Verify a change
1. Syntax: `node --check hub\*.mjs widgets\ring\server.mjs`; for PowerShell: `[scriptblock]::Create((gc <file> -Raw))`.
2. Restart the hub and/or the affected widget (above).
3. `GET /api/health` is ok, `GET /api/widgets` shows all 8 widgets + `ringserver` running and visible, Ring server answers on 127.0.0.1:8765.
4. Show/hide each widget through `/api/widgets/<name>/hide` then `/show` and confirm `visible` flips; check `data\<widget>-crash.log` and `data\hub\*.log`.
5. Before commit: `git status`; `git diff --cached --name-only` must not list anything under `data/`, `secrets/`, `archive/`, and grep the staged diff for tokens/keys.
6. Commit and push normally. No force push.