# AGENTS.md - WidgetButler

Guidance for AI coding agents (and humans) working in this repo. `CLAUDE.md` points here.

## Layout
- `widgets\<key>\` - one folder per desktop widget (PowerShell/WPF): `usage`, `gratitude`, `physique`, `hue`, `meal`, `weight`, `ring`, `whoop`. Each has:
  - `widget.json` - manifest: `name`, `order`, `entry` (`<key>-widget.ps1`), `about` (for the bot's prompt), `callers` (hub token names its scripts use), optional `daemons`. The hub only knows a widget through this file.
  - `<key>-widget.ps1` - the window; `<key>-ai.ps1` etc. - helpers; `tools.mjs` - the hub side: the bot's AI tools for this widget, their Bot-tab `labels`, and any Telegram handlers (`hHue`, `mealCmd`...).
  - `widgets\ring\server.mjs` - Ring server (Node) on **127.0.0.1:8765**, declared as the Ring widget's daemon `ringserver`; the Ring widget talks to it.
  - `widgets\whoop\whoop-login.cmd` - one-time WHOOP OAuth login. Its callback port comes from `redirect_uri` (or `callback_port`) in `secrets\whoop-config.json`. Do not use 8765 (Ring); the planned callback is `http://localhost:8767/callback`.
- `hub\` - `hub.mjs` (main program on **127.0.0.1:8766**: Telegram bot, supervisor, show/hide API, AI gateway, control panel),
  `registry.mjs` (reads every `widgets\*\widget.json` and `tools.mjs`: builds `WIDGETS`, the widget tools and prompt `GROUPS`, Bot-tab labels and AI `CALLERS`; read once at hub start), `lib.mjs` (helpers shared by the hub and the widgets' `tools.mjs`: `log`, `tool()`, file/date helpers, `runPs`, `hooks`), `check-widgets.mjs` (checks every widget is wired in everywhere),
  `bot.mjs` (Telegram commands and alerts, the hub's own AI tools, and the AI loop that routes plain-language messages to the widgets' tools), `supervisor.mjs` (launch/restart, named-pipe show/hide),
  `actions.mjs` (shared action registry used by the AI tools, Telegram, tray and panel), `rules.mjs` (bot settings, see below), `ai\` (gateway, cost caps), `ai-config.json`,
  `panel\index.html` (the hub UI: Widgets / Bot / Usage tabs, served at http://127.0.0.1:8766/, read once at hub start, so restart the hub after editing it), `tray\` (C# .NET 8 tray app; left-click opens the hub window, a WebView2 showing the panel).
- `shared\` - `paths.ps1` / `paths.mjs` (the single source of truth for every path), `widget-ipc.ps1` (pipe `\\.\pipe\widgetbutler-<name>`), `hub-client.ps1` (`Invoke-AiChat`), `layout-lib.ps1`, `lock-lib.ps1`.
- `.claude\skills\` - `create-widget` (how to add a widget, its templates, and the widget conventions) and one `<key>-widget` skill per widget (files, data formats, hub side, gotchas, how to check it). Other agents: read these as plain docs.
- `docs\ARCHITECTURE.md`, `README.md`.

## Adding or changing a widget
Follow `.claude\skills\create-widget\SKILL.md`. Never add a widget by editing `WIDGETS`, `AI_TOOLS`, `GROUPS`, `CALLERS` or the panel; add the folder with its `widget.json`. After any widget change run `node hub\check-widgets.mjs` (must report 0 errors), and update that widget's skill when its files, data formats or tools change.

Always build paths from `shared\paths.*` (`$WH_DATA`, `$WH_SECRETS`, `P.DATA`...). Never hard-code the old `~\.usage-widgets`, `~\.whoop-widget`, `~\.ring-widget` folders (or the old hub dot-folder in `~\`), Desktop script paths, or `*.old-2026-11-01` folders.

## Data and secrets (gitignored - NEVER commit)
- `data\` - runtime state, logs, caches: `hub\bot.json` (bot settings, below), `hub\webview2\` (hub window browser profile), `layout.json`, `ai-usage.jsonl` (AI cost log), `hub-state.json`, `meal-*.json`, `weight-backup\`, `ring\`, `whoop\`, `hub\` logs. `xai-usage.jsonl` is the old Grok-era log, still counted toward the caps. `claude-limits.json` (Claude plan 5-hour/weekly limits for the Usage widget) is written by `shared\claude-limits-save.mjs`, called hourly by the desktop app's scheduled task "Claude usage for widget" (`~\.claude\scheduled-tasks\claude-usage-widget`), and by `shared\claude-statusline.mjs`, the Claude Code `statusLine` command in `~\.claude\settings.json` (terminal sessions only; the desktop app doesn't run statuslines).
- `secrets\` - tokens/keys: `hub-tokens.json`, `telegram.json`, `anthropic.key` (Claude API key), `hue.json`, `ring-token.json`, `whoop-config.json`, `whoop-tokens.json`.
- `archive\` - old stuff.
- Gratitude / physique / weight personal logs live in Documents (`$WH_DOCS`).

**Hard rule:** never commit `data\`, `secrets\`, `archive\`, or any personal content (journal entries, weights, meal logs, photos, tokens, keys, chat IDs). Never print secret values in logs or output. Before committing, run `git status` and check the staged diff (see "Verify").

## AI (Claude)
The AI provider is Anthropic's Claude (moved from xAI Grok on 2026-11-01). All AI calls go through `hub\ai\gateway.mjs` (`POST /ai/chat`), which uses the `@anthropic-ai/sdk` package (`hub\node_modules`, run `npm install` in `hub\` after a fresh clone).
- Callers send an OpenAI-style chat body (`messages`, `response_format`, `image_url` parts, `tools`) and get `choices[0].message` back; the gateway translates to and from the Claude Messages API. PowerShell widgets call it with `Invoke-AiChat <caller> <jsonBody> <timeoutSec>` from `shared\hub-client.ps1`. There is no direct-to-API fallback.
- Model, effort and token limits per task (`chat`, `json`, `vision`) live in `hub\ai-config.json`; the model is `claude-sonnet-5-5`. Do not send `temperature`/`top_p`/`top_k` (the API rejects them). Refusal fallbacks are on (`"fallbacks": "default"`).
- The key is read from `secrets\anthropic.key` (falls back to the `ANTHROPIC_API_KEY` env var).

## Bot settings (Bot tab)
`hub\rules.mjs` owns `data\hub\bot.json`: owner name, the owner's rules (on/off, from `default` / `panel` / `telegram`), tools switched off, alerts (`hue_on_hours`, `hue_snooze_min`, Ring ding/person/motion, widget down, Ring server down) and limits (`asks_per_day`, `memory_turns`). It is re-read whenever the file changes, and every value is clamped on load and save.
- The Telegram system prompt is built by `buildSystem()`: a widget list generated from `GROUPS` in `bot.mjs` (only switched-on tools), the fixed `CORE_RULES`, then the owner's rules. A widget's tools form its group automatically (from its `tools.mjs`, with `about` from its `widget.json`); a new hub-level tool must be added to a group in `GROUPS` in `bot.mjs`, or the prompt won't list it.
- `GET /api/bot` returns the settings, core rules, groups and the exact prompt; `PUT /api/bot` (partial settings) is allowed only for the `panel`, `cli` and `tray` tokens, and so is `POST /api/actions/bot_rules`.
- The bot adds rules itself through the `bot_rules` tool when told "from now on ..."; `/rules` lists them.
- Tool switches only limit the bot; `POST /api/actions/<name>` ignores them.
- The hub API rejects any `Host` header other than `127.0.0.1:8766` / `localhost:8766`.

## AI cost caps
Caps in `hub\ai-config.json` -> `caps`: **$1/day** (`daily_usd`), **$5/month** (`monthly_usd`) and **$5 total** (`total_usd`), plus per-caller daily caps. Do not raise them or route around the gateway without Benny's explicit OK. Check spend with `GET /ai/usage`, Telegram `/usage`, or the Usage widget.

## Start / restart
- Login start: Startup shortcut `WidgetButler.lnk` -> `wscript hub\start-hub.vbs` -> `node hub\hub.mjs`. That is the only active Startup shortcut. The supervisor starts each widget and the Ring server through `hub\run-hidden.vbs` (`spawnWidget` in `bot.mjs`): a hidden console, so Windows Terminal never opens a window for it in Alt+Tab. The old per-widget `.lnk.disabled` files and `archive\startup\*.lnk` are only kept for rollback.
- Restart the hub (widgets keep running):
  ```powershell
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ? CommandLine -match 'hub\.mjs' | % { Stop-Process -Id $_.ProcessId -Force }
  Start-Process wscript.exe '"C:\Users\Ben\widgetbutler\hub\start-hub.vbs"'
  ```
- Widgets and Ring server (via the hub API; token = `cli` entry in `secrets\hub-tokens.json`):
  ```powershell
  $t=(gc secrets\hub-tokens.json -Raw|ConvertFrom-Json).cli; $H=@{Authorization="Bearer $t"}
  irm http://127.0.0.1:8766/api/widgets -Headers $H                                   # status + visibility
  irm http://127.0.0.1:8766/api/widgets/<name>/restart -Method Post -Headers $H       # name or 'all'; 'ringserver' = Ring server
  irm http://127.0.0.1:8766/api/widgets/<name>/show|hide|toggle -Method Post -Headers $H
  ```
  Telegram: `/restart <name>`, `/show [name]`, `/hide [name]`, `/status`. Tray: left-click opens the hub window; **Win+Shift+W** or the menu's "Toggle all" toggles all widgets.

## Rebuild the tray app
```powershell
Get-Process WidgetButlerTray -EA 0 | Stop-Process
dotnet publish hub\tray -c Release -o hub\tray\bin
```
The hub restarts `hub\tray\bin\WidgetButlerTray.exe` within a minute (or start it yourself; `--open` opens the hub window at start). The hub window uses the `Microsoft.Web.WebView2` package (the runtime ships with Windows 11; without it the tray opens the panel in the browser). The build prints an MSB3277 `WindowsBase` warning from that package's WPF assembly; it is harmless.

## Verify a change
1. Syntax: `gci hub\*.mjs, widgets\*\*.mjs | % { node --check $_.FullName }` (one file per `node --check`; with several it only checks the first), and `node hub\check-widgets.mjs` (0 errors); for PowerShell: `[scriptblock]::Create((gc <file> -Raw))`. Try a Telegram message without Telegram: `node hub\bot.mjs test "<text>"` (run it from PowerShell; Git Bash rewrites a leading `/` into a path). It uses real AI spend and real tools.
2. Restart the hub and/or the affected widget (above).
3. `GET /api/health` is ok, `GET /api/widgets` shows every widget in `widgets\` + `ringserver` running and visible, Ring server answers on 127.0.0.1:8765.
4. Show/hide each widget through `/api/widgets/<name>/hide` then `/show` and confirm `visible` flips; check `data\<widget>-crash.log` and `data\hub\*.log`.
5. Before commit: `git status`; `git diff --cached --name-only` must not list anything under `data/`, `secrets/`, `archive/`, and grep the staged diff for tokens/keys.
6. Never commit straight to `main`. Work on a branch (create one if you're on `main`), push it, open a PR (`gh pr create`), merge it (`gh pr merge --merge --delete-branch`), then `git switch main; git pull`. No force push.