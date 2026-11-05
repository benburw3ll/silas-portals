# AGENTS.md - WidgetButler

Guidance for AI coding agents (and humans) working in this repo. `CLAUDE.md` points here.

## Where things stand

WidgetButler is being rebuilt from v0.1 into a product platform: a Tauri 2 shell, a TypeScript core service and web-UI plugins. v0.1 is the PowerShell widgets plus the Node hub, tagged `v0.1.0`. Both systems run side by side until every widget is ported.

- **New platform:** `apps/`, `packages/`, `plugins/`. **All new features go here.** Design: `docs/ARCHITECTURE.md`. Decisions: `docs/adr/`. What's ported so far: `docs/migration/status.md`.
- **Legacy v0.1:** `hub/`, `widgets/`, `shared/`. This is what runs Benny's desktop today. **Frozen:** bug fixes, security fixes and migration switches only. No new features or widgets. Retired in M8. Details are in "Legacy v0.1" below.

## Hard rules

1. **Never commit** `data/`, `secrets/` or `archive/`, or any personal content: journal entries, weights, meals, medications, photos, tokens, keys, chat IDs. Never print secret values in logs or output. Tests and fixtures use **synthetic data only**.
2. **No user-specific values in new code.** No names, pronouns, life details, health details, `C:\Users\Ben` or `America/Chicago`. These come from the owner profile, settings or the data home (ADR-0007): plugins use `ctx.owner()` and `ctx.dayOf()`. Legacy has some of them; don't add more. `pnpm check` refuses user folders, hard-coded time zones outside tests, and the owner's name in new-platform code.
3. **AI caps:** $1/day, $5/month, $5 total, plus caps per caller. Never raise them or route around them without Benny's explicit OK. Every AI call goes through a gateway that counts it: legacy `hub/ai/gateway.mjs`, or core's AI service (ADR-0008). Tests use a fake AI client. Real verification calls in dev use the dev key `secrets\anthropic-dev.key`.
4. **Never commit straight to `main`.** No force pushes, and never skip hooks (`--no-verify`).

## Workflow

- **One branch per task.** When other sessions may be active, work in your own git worktree (in Claude Code: `EnterWorktree`, under `.claude/worktrees/`). Never switch branches in the main checkout `C:\Users\Ben\widgethub` while another session may be using it.
- **Verify legacy changes from the main checkout.** `shared/paths.*` hard-code `C:\Users\Ben\widgetbutler`, which is currently a junction to the main checkout, so legacy code started from a worktree still loads main's files. Edit and commit wherever you like, but verify live from the main checkout (see "Verify a legacy change").
- **One PR per step.** PR titles use Conventional Commits: `type(scope): summary`.
  - Types: `feat`, `fix`, `refactor`, `docs`, `test`, `build`, `ci`, `chore`, `perf`.
  - Scope: the plugin, app or package, or `v0.1` for legacy.
- **Merging:** right after opening the PR, turn on auto-merge: `gh pr merge <n> --auto --squash --delete-branch`. GitHub squash-merges it once the required checks pass (the ruleset "main: CI must pass"), so there's no need to wait or ask. A failing check blocks it: fix the cause. Once merged, if you're in the main checkout, run `git switch main; git pull --ff-only`. Benny reviews at the end of each milestone.
- **Before opening a PR:**
  1. Run the checks for what you touched: `pnpm check` for the new platform (from M0.4), and "Verify a legacy change" for v0.1.
  2. Run `git status`, and make sure `git diff --cached --name-only` lists nothing under `data/`, `secrets/` or `archive/`.
- **Significant decisions get an ADR** in `docs/adr/` (copy `0000-template.md`). To change an accepted decision, write a new ADR that supersedes it.
- **When a plugin's migration status changes,** update `docs/migration/status.md` in the same PR. Cutovers follow `docs/migration/cutover-template.md`.

## New platform

It's being built in M0–M2; see the roadmap in `docs/ARCHITECTURE.md`.

- **Setup:** Node 26 LTS (`.node-version`) and pnpm 12 (`npm i -g pnpm@12`; Node no longer ships Corepack). Then run `pnpm install` at the repo root. Dependency install scripts are blocked, and versions published less than 3 days ago are refused (`minimumReleaseAge` in `pnpm-workspace.yaml`). Don't add exceptions without saying why in the PR.
- **Gate:** `pnpm check` checks the generated plugin lists, the plugin rules (`scripts/check-plugins.ts`) and for personal values in code (`scripts/check-personal.ts`), then runs format check, lint (type-aware; floating promises are errors), typecheck and tests. Lint runs with an 8 GB heap: one TypeScript program per tsconfig outgrew Node's default 4 GB. It must pass before every PR. `pnpm format` fixes formatting.
- **Plugins:** follow the `create-plugin` skill (`.claude/skills/create-plugin/SKILL.md`). Start one with `pnpm new:plugin <id>`; `pnpm check` runs `scripts/check-plugins.ts` on every plugin folder. Run `pnpm gen:plugins` after removing one. Action, event and job names are `<id>.<name>` and are public contracts: renaming one needs an alias. Plugins call Claude only through `ctx.ai`, never the Anthropic SDK directly, so every call is capped and counted. More in `apps/core/README.md` ("Plugins", "AI").
- **Desktop shell** (`apps/desktop`, Windows only; needs rustup and the VS Build Tools C++ workload): `pnpm desktop dev` runs it on the dev home with core from source, `pnpm desktop check` runs rustfmt, clippy and the Rust tests, and `pnpm desktop build` stages a release in `apps/desktop/dist/`. Set `WIDGETBUTLER_HOME` to a test home before running a staged build. After changing its window or layout code, run the self-test and `docs/testing/desktop-checklist.md`. Widget places and locks live in core (`/v1/layout`); at a widget's cutover, `cli layout import-legacy <id>` brings its v0.1 place over. Rust builds share `CARGO_TARGET_DIR` (default `%LOCALAPPDATA%\cargo-target\widgetbutler`) and run at most 8 jobs with no fat LTO (ADR-0010). Details in `apps/desktop/README.md`.
- **Core ops:** `pnpm --filter @widgetbutler/core cli doctor` checks a data home end to end (read-only, safe while core runs); `cli secrets import-legacy` copies v0.1's Claude and Hue secrets and the dev bot's token (the live bot's only with `--with-telegram`, at the Telegram cutover; WHOOP's and Ring's rotating tokens only with `--with-whoop-tokens` and `--with-ring-token`, at their cutovers, and `cli secrets export-legacy --ring-token` hands Ring's back for a rollback); `cli telegram status|enable|disable` shows and switches core's Telegram bot, which never polls the live bot while v0.1 may (ADR-0011); `pnpm bundle:core` builds the runnable `apps/core/dist/`. Details in `apps/core/README.md` ("Command line and bundle").
- **Hooks** (`lefthook.yml`, installed by `pnpm install`, shared by every worktree; run `pnpm install` once in each checkout so they find lefthook):
  - pre-commit: `scripts/guard-staged.ts` refuses anything under `data/`, `secrets/` or `archive/`, `*.key`, `.env*` and `profile.local.json`, plus secret-shaped strings in added lines. It also runs gitleaks when installed (`winget install Gitleaks.Gitleaks`).
  - commit-msg: the first line must be a Conventional Commits header.
  - pre-push: refuses pushes to `main`.

  If a hook blocks you, fix the cause. A deliberately fake secret in a test needs `guard:allow-secret` on its line, or better, assemble it at runtime.

- **Dependencies:** add shared ones to the `catalog:` in `pnpm-workspace.yaml` with an exact version, and reference them as `"catalog:"`. Only add a dependency when it clearly earns its place.
- **TypeScript:** stays on 6.0 until typescript-eslint supports 7. Code runs directly as `.ts` under Node (type stripping), so use only erasable syntax: no `enum`, no `namespace`, no parameter properties. Import local files with their `.ts` extension.
- **Dev data:** every dev and test run sets `WIDGETBUTLER_HOME` (normally `<worktree>\.dev-home`, which is gitignored), so it never touches the real data home `%LOCALAPPDATA%\WidgetButler`. Nothing is exported anywhere unless a profile names export folders (ADR-0013).
- **Legacy files:** core reads them only when `WIDGETBUTLER_LEGACY_ROOT` is set. It never writes them, except the shared AI ledger and cutover steps (ADR-0007).
- **Ports:** core binds a free port and writes it to `<home>\core.json`. Don't hard-code core's port.
- **Ports already taken:** 8765 (v0.1's Ring server: stopped since Ring's cutover on 2026-11-05, but kept free for a rollback until M8), 8766 (legacy hub), 8767 (WHOOP's OAuth callback, `plugins/whoop`). A plugin's OAuth callback port is declared in its manifest's `callbackPorts`, and core listens on it only while a sign-in waits (`ctx.loopback`, ADR-0016).
- **Plugin secrets and files:** `ctx.secrets` stores a plugin's secrets as `<id>.<name>`, read-only in shadow mode; `ctx.blobs` keeps its images and MP4 clips in `<home>\blobs\<id>\`, which the nightly database backup doesn't cover (ADR-0016).

## Legacy v0.1 (`hub/`, `widgets/`, `shared/`)

### Layout

- `widgets\<key>\` - one folder per desktop widget (PowerShell/WPF): `usage`, `gratitude`, `physique`, `hue`, `meal`, `weight`, `ring`, `whoop`. `usage` is cut over to `plugins/usage` (2026-11-03): the hub keeps it stopped, its `tools.mjs` still serves the bot's `ai_usage` tool and `/usage`, and the folder goes once rollback ends on 2026-11-10. `weight` and `gratitude` are cut over to `plugins/weight` and `plugins/gratitude` (2026-11-04, ADR-0012): the hub keeps them stopped, core no longer bridges their tools, and the folders go once rollback ends on 2026-11-11. `whoop` and `physique` are cut over to `plugins/whoop` and `plugins/physique` (2026-11-04, M6) on the same terms; core holds WHOOP's tokens and refreshes them, and the folders go once rollback ends on 2026-11-11. `hue` and `meal` are cut over to `plugins/hue` and `plugins/meal` (2026-11-04, M5): the hub keeps them stopped, core no longer bridges their tools and answers `/hue`, `/meal`, `/check`, `/endday` and `/plan` itself, nothing uses `data\meal-cmds` any more, and the folders go once rollback ends on 2026-11-11. `ring` is cut over to `plugins/ring` (2026-11-05, M7, ADR-0017): the hub keeps the widget and its `ringserver` daemon stopped and v0.1's four Ring alerts off; core holds Ring's token, runs the Ring client itself and answers `/ring` and the Ring tools; and the folder goes once rollback ends on 2026-11-12. Each has:
  - `widget.json` - manifest: `name`, `order`, `entry` (`<key>-widget.ps1`), `about` (for the bot's prompt), `callers` (hub token names its scripts use), optional `daemons`. The hub only knows a widget through this file.
  - `<key>-widget.ps1` - the window; `<key>-ai.ps1` etc. - helpers; `tools.mjs` - the hub side: the bot's AI tools for this widget, their Bot-tab `labels`, and any Telegram handlers (`hHue`, `mealCmd`...).
  - `widgets\ring\server.mjs` - Ring server (Node) on **127.0.0.1:8765**, declared as the Ring widget's daemon `ringserver`; the Ring widget talks to it. Stopped since the cutover (2026-11-05), and kept for a rollback only.
  - `widgets\whoop\whoop-login.cmd` - one-time WHOOP OAuth login, for a rollback only since the cutover (core signs in itself, on 8767). Its callback port comes from `redirect_uri` (or `callback_port`) in `secrets\whoop-config.json`, which is still `http://localhost:8765/callback` (it works because the listener takes IPv6 `::1`, beside the Ring server on `127.0.0.1`).
- `hub\` - `hub.mjs` (main program on **127.0.0.1:8766**: Telegram bot, supervisor, show/hide API, AI gateway, control panel),
  `registry.mjs` (reads every `widgets\*\widget.json` and `tools.mjs`: builds `WIDGETS`, the widget tools and prompt `GROUPS`, Bot-tab labels and AI `CALLERS`; read once at hub start), `lib.mjs` (helpers shared by the hub and the widgets' `tools.mjs`: `log`, `tool()`, file/date helpers, `runPs`, `hooks`), `check-widgets.mjs` (checks every widget is wired in everywhere),
  `bot.mjs` (Telegram commands and alerts, the hub's own AI tools, and the AI loop that routes plain-language messages to the widgets' tools), `supervisor.mjs` (launch/restart, named-pipe show/hide),
  `actions.mjs` (shared action registry used by the AI tools, Telegram, tray and panel), `rules.mjs` (bot settings, see below), `ai\` (gateway, cost caps), `ai-config.json`,
  `panel\index.html` (the hub UI: Widgets / Bot / Usage tabs, served at http://127.0.0.1:8766/, read once at hub start, so restart the hub after editing it. The page carries no token: only the tray's hub window works, because the tray injects the `panel` token as `window.__HUB_TOKEN__`. In a normal browser the page says to open the hub from the tray), `tray\` (C# .NET 8 tray app; left-click opens the hub window, a WebView2 showing the panel).
- `shared\` - `paths.ps1` / `paths.mjs` (the single source of truth for every legacy path), `widget-ipc.ps1` (pipe `\\.\pipe\widgetbutler-<name>`), `hub-client.ps1` (`Invoke-AiChat`), `layout-lib.ps1`, `lock-lib.ps1`.
- `.claude\skills\` - `create-widget` (legacy widget conventions; frozen, so no new widgets) and one `<key>-widget` skill per widget (files, data formats, hub side, gotchas, how to check it). Other agents: read these as plain docs.
- The folder `C:\Users\Ben\widgetbutler` is a junction to `C:\Users\Ben\widgethub` until Benny runs `C:\Users\Ben\finish-widgetbutler-rename.ps1` (it needs every session closed). After that the folder is really `widgetbutler`; run `git worktree repair` in any worktree made before the rename.

### Fixing a legacy widget

No new legacy widgets. New ones are plugins on the new platform. To fix an existing widget, follow the conventions in `.claude\skills\create-widget\SKILL.md`. Never edit `WIDGETS`, `AI_TOOLS`, `GROUPS`, `CALLERS` or the panel by hand; the hub builds them from each folder's `widget.json`. After any widget change run `node hub\check-widgets.mjs` (must report 0 errors), and update that widget's skill when its files, data formats or tools change.

Always build legacy paths from `shared\paths.*` (`$WH_DATA`, `$WH_SECRETS`, `P.DATA`...). Never hard-code the old `~\.usage-widgets`, `~\.whoop-widget`, `~\.ring-widget` folders (or the old hub dot-folder in `~\`), Desktop script paths, or `*.old-2026-11-01` folders.

### Data and secrets (gitignored - NEVER commit)

- `data\` - runtime state, logs, caches: `hub\bot.json` (bot settings, below), `hub\webview2\` (hub window browser profile), `layout.json`, `ai-usage.jsonl` (AI cost log, shared with the new core during the migration; ADR-0008), `hub-state.json`, `meal-*.json`, `weight-backup\`, `ring\`, `whoop\`, `hub\` logs. `xai-usage.jsonl` is the old Grok-era log, still counted toward the caps. `claude-limits.json` (Claude plan 5-hour/weekly limits, read by the new `usage` plugin since its cutover) is written by `shared\claude-limits-save.mjs`, called hourly by the desktop app's scheduled task "Claude usage for widget" (`~\.claude\scheduled-tasks\claude-usage-widget`), and by `shared\claude-statusline.mjs`, the Claude Code `statusLine` command in `~\.claude\settings.json` (terminal sessions only; the desktop app doesn't run statuslines).
- `secrets\` - tokens/keys: `hub-tokens.json`, `telegram.json`, `anthropic.key` (Claude API key), `anthropic-dev.key` (dev key for test calls, once created), `hue.json`, `ring-token.json` (renamed `.migrated` at Ring's cutover: core holds the token), `whoop-config.json`, `whoop-tokens.json` (`.migrated`). Optional hardening, so that only your Windows account can read the folder: `icacls secrets /inheritance:r /grant:r "${env:USERNAME}:(OI)(CI)F"` (PowerShell, from the repo root).
- `archive\` - old stuff, and cutover zips.
- Gratitude / physique / weight personal logs live in Documents (`$WH_DOCS`). Since 2026-11-04, core owns the weight, gratitude and physique data and keeps it in its database only (ADR-0013), with physique's images in the data home's `blobs\physique\` (ADR-0016); v0.1's copies there are left from before the cutover, and v0.1 must not write them. WHOOP's tokens moved into core's secrets the same day; `secrets\whoop-tokens.json` was renamed `.migrated`.

### AI (Claude)

The AI provider is Anthropic's Claude (moved from xAI Grok on 2026-11-01). All legacy AI calls go through `hub\ai\gateway.mjs` (`POST /ai/chat`), which uses the `@anthropic-ai/sdk` package (`hub\node_modules`, run `npm install` in `hub\` after a fresh clone).

- Callers send an OpenAI-style chat body (`messages`, `response_format`, `image_url` parts, `tools`) and get `choices[0].message` back; the gateway translates to and from the Claude Messages API. PowerShell widgets call it with `Invoke-AiChat <caller> <jsonBody> <timeoutSec>` from `shared\hub-client.ps1`. There is no direct-to-API fallback.
- Model, effort and token limits per task (`chat`, `json`, `vision`) live in `hub\ai-config.json`; the model is `claude-sonnet-5-5`. Do not send `temperature`/`top_p`/`top_k` (the API rejects them). Refusal fallbacks are on (`"fallbacks": "default"`).
- The key is read from `secrets\anthropic.key` (falls back to the `ANTHROPIC_API_KEY` env var).
- Caps: `hub\ai-config.json` -> `caps`: **$1/day** (`daily_usd`), **$5/month** (`monthly_usd`) and **$5 total** (`total_usd`), plus per-caller daily caps (hard rule 3). Check spend with `GET /ai/usage`, Telegram `/usage`, or the Usage widget.

### Bot settings (Bot tab)

**Moved to core on 2026-11-03 (M3.8).** Core's assistant answers Telegram and owns the rules, tool switches and limits (the hub window's Assistant tab, `apps/core/README.md`). v0.1's poller is off (`"poller": false` in `data\hub\config.json`); core hands v0.1's own commands and alert buttons back to the hub (`POST /api/telegram/update`). What follows describes v0.1's side, which still sends its Ring and widget-down alerts. Hue's "on too long" alert moved to core at the Hue cutover (`hue.onTooLong`, ADR-0015): v0.1's `alerts.hue_on_hours` is 0, its "never ask".

`hub\rules.mjs` owns `data\hub\bot.json`: owner name, the owner's rules (on/off, from `default` / `panel` / `telegram`), tools switched off, alerts (`hue_on_hours`, `hue_snooze_min`, Ring ding/person/motion, widget down, Ring server down; Hue's and Ring's are off since their cutovers, when core's alerts took over) and limits (`asks_per_day`, `memory_turns`). It is re-read whenever the file changes, and every value is clamped on load and save.

- The Telegram system prompt is built by `buildSystem()`: a widget list generated from `GROUPS` in `bot.mjs` (only switched-on tools), the fixed `CORE_RULES`, then the owner's rules. A widget's tools form its group automatically (from its `tools.mjs`, with `about` from its `widget.json`); a new hub-level tool must be added to a group in `GROUPS` in `bot.mjs`, or the prompt won't list it.
- `GET /api/bot` returns the settings, core rules, groups and the exact prompt; `PUT /api/bot` (partial settings) is allowed only for the `panel`, `cli` and `tray` tokens, and so is `POST /api/actions/bot_rules`.
- The bot adds rules itself through the `bot_rules` tool when told "from now on ..."; `/rules` lists them.
- Tool switches only limit the bot; `POST /api/actions/<name>` ignores them.
- The hub API rejects any `Host` header other than `127.0.0.1:8766` / `localhost:8766`. Every route except `GET /` and `/api/health` needs a Bearer token from `secrets\hub-tokens.json`, including `POST /alert`. Tokens and widget keys are looked up as own entries only, so `constructor` or `__proto__` never match.
- The Ring server (127.0.0.1:8765) answers only to the Host `127.0.0.1:8765` / `localhost:8765`.
- `data\hub\bot.log` records only metadata (command and tool names, ok/error, timings, lengths), never message text or tool arguments. Keep it that way.
- **Telegram migration switch (ADR-0011):**
  - `"poller": false` in `data\hub\config.json` stops the hub's `getUpdates` poller at its next start, leaving it to the new core. It's on by default. The hub keeps sending its alerts and replies with the same token either way.
  - `GET /api/health` reports `telegramPoller`. Core polls the live bot only once that is `false`.
  - Core hands each command and button it doesn't own to `POST /api/telegram/update` (`panel`, `cli` and `tray` tokens only; one update, at most 64 KB). The hub runs it through `handleUpdate()`, the poller's own path with the same chat check, and answers 202.
  - While the poller is off, the Bot tab says that its rules, tool switches and limits now live in the new hub's Assistant tab.

### Start / restart

- Login start: Startup shortcut `WidgetButler.lnk` -> `wscript hub\start-hub.vbs` -> `node hub\hub.mjs`. That is the only active Startup shortcut. The supervisor starts each widget and the Ring server through `hub\run-hidden.vbs` (`spawnWidget`): a hidden console, so Windows Terminal never opens a window for it in Alt+Tab. The old per-widget shortcuts are kept only in `archive\startup\*.lnk`, for rollback. Never leave a renamed or disabled file in the Startup folder: Windows tries to open every file there at login, and one it has no app for (such as `*.lnk.disabled`) brings up "How do you want to open this file?" at each login. The tray's "Start at login" parks `WidgetButler.lnk` in `data\hub\` while it's off. The new desktop shell starts itself, from `WidgetButler` under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` (its tray's "Start with Windows").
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

### Rebuild the tray app

```powershell
Get-Process WidgetButlerTray -EA 0 | Stop-Process
dotnet publish hub\tray -c Release -o hub\tray\bin
```

The hub restarts `hub\tray\bin\WidgetButlerTray.exe` within a minute (or start it yourself; `--open` opens the hub window at start). The hub window uses the `Microsoft.Web.WebView2` package (the runtime ships with Windows 11; without it the tray opens the panel in the browser). The build prints an MSB3277 `WindowsBase` warning from that package's WPF assembly; it is harmless.

### Verify a legacy change

Run these from the main checkout (see "Workflow").

1. Syntax: `gci hub\*.mjs, widgets\*\*.mjs | % { node --check $_.FullName }` (one file per `node --check`; with several it only checks the first), and `node hub\check-widgets.mjs` (0 errors); for PowerShell: `[scriptblock]::Create((gc <file> -Raw))`. Try a Telegram message without Telegram: `node hub\bot.mjs test "<text>"` (run it from PowerShell; Git Bash rewrites a leading `/` into a path). Since M3.8 this runs v0.1's old bot, not the live assistant; use "Try it" in the hub window's Assistant tab for that. It uses real AI spend and real tools.
2. Restart the hub and/or the affected widget (above).
3. `GET /api/health` is ok, `GET /api/widgets` shows every widget in `widgets\` + `ringserver` running and visible, Ring server answers on 127.0.0.1:8765.
4. Show/hide each widget through `/api/widgets/<name>/hide` then `/show` and confirm `visible` flips; check `data\<widget>-crash.log` and `data\hub\*.log`.
5. Ship it through a branch and PR (see "Workflow").
