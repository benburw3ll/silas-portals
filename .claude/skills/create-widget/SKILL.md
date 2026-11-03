---
name: create-widget
description: Conventions for the legacy v0.1 PowerShell widgets (manifest, PowerShell UI, hub tools, AI caller, docs, per-widget skill, hub\check-widgets.mjs). v0.1 is frozen, so use this only as the reference when fixing an existing legacy widget. Do NOT use it to create a new widget; new widgets are plugins on the new platform (see docs/ARCHITECTURE.md).
---

> **Frozen (2026-11-01).** v0.1 takes bug fixes, security fixes and migration switches only (`docs/adr/0002-strangler-migration.md`). New widgets are built as plugins under `plugins/<id>/` on the new platform: use the `create-plugin` skill (`.claude/skills/create-plugin/SKILL.md`). Keep using this file as the reference for how existing legacy widgets are wired, when fixing them.

# Create a widget

A widget is one folder, `widgets/<key>/`. The hub finds it through its `widget.json` (`hub/registry.mjs`) and builds the supervisor table, the bot's tools and prompt, the Bot tab's switches and the AI caller tokens from it. So adding a widget only means adding the folder, its skill and two doc lines. **Do not edit `WIDGETS`, `AI_TOOLS`, `GROUPS`, `CALLERS` or the panel by hand.**

Read `AGENTS.md` first: its data/secrets rules, AI cost caps and Verify steps apply here.

## 1. Settle the design with the user
Ask about anything you can't work out, in one short round:
- **Key**: lowercase letters/digits, e.g. `sleep`. It names the folder, the pipe (`\\.\pipe\widgetbutler-<key>`), the layout entry, the API path and the tool prefix. It can't be changed later without care, so get it right.
- **Name** as shown (e.g. `Sleep`), and what the widget shows.
- **Data source**: a local file it owns, an external API (needs a secret and maybe a login script), or another widget's data.
- **Telegram bot**: what should the bot be able to read or do here? (Read tools are cheap; writes need care.)
- **AI**: does the widget itself call Claude? Every call goes through the hub gateway and counts against the $1/day, $5/month, $5 total caps.
- **Daemon**: does it need a helper server process (like the Ring server)? Usually no.

## 2. Scaffold from the templates
Copy from `.claude/skills/create-widget/templates/`, replacing `__KEY__` and `__NAME__`:

| Template | Goes to |
|---|---|
| `widget.json` | `widgets/<key>/widget.json` |
| `template-widget.ps1` | `widgets/<key>/<key>-widget.ps1` |
| `tools.mjs` | `widgets/<key>/tools.mjs` (skip if the bot gets nothing) |
| `template-ai.ps1` | `widgets/<key>/<key>-ai.ps1` (only if it uses AI) |
| `SKILL.md` | `.claude/skills/<key>-widget/SKILL.md` |

### widget.json
- `name`, `entry` (`<key>-widget.ps1`), `about` (a few words; it goes in the bot's system prompt to route messages here, e.g. "daily scale weigh-ins in lbs").
- `order`: a unique number; it sets the position in the Widgets tab, `/status` and the prompt. Use the next free one.
- `callers`: the hub token names its scripts use, normally `["<key>"]` if it calls `Invoke-AiChat '<key>'`. A widget may have more than one (gratitude uses `gratitude` and `reflection`, so each gets its own spend line). The hub creates the token in `secrets\hub-tokens.json` on its next start.
- `daemons` (optional): `[{ "key": "<key>server", "name": "<Name> server", "entry": "server.mjs" }]`. A `.mjs` entry runs with Node, and daemons get no show/hide.

## 3. The UI (`<key>-widget.ps1`)
The template is a working widget: it renders a value from `data\<key>.json`. Keep its skeleton:
- **First line after `param`**: `. 'C:\Users\Ben\widgetbutler\shared\paths.ps1'`. It's the only hard-coded path allowed. Build every other path from `$WH_DATA`, `$WH_DOCS`, `$WH_SECRETS`, `$WH_WIDGETS`, `$WH_SHARED`.
- **`-preview` switch**: sample data, render off-screen to `data\<key>-preview.png`, then close. That's how you check the look without disturbing the running widget.
- **Layout and pin**: `LoadPos/SavePos '<key>'` (layout-lib) and `AttachLock '<key>'` (lock-lib). Both store in `data\layout.json`.
- **`Bot`** (bottom of the z-order while pinned) and the 350 ms fade-in: same as every other widget.
- **Last before `ShowDialog`**: `Start-WidgetIpc '<key>' $w {Refresh}`, skipped in preview. The scriptblock runs on `reload` (the hub sends it after the bot writes this widget's data). The pipe also handles show/hide and writes `data\<key>-crash.log` on unhandled UI errors.
- Look: the shared dark palette (`$PAL`), Segoe UI and Cascadia Mono, a 6 px corner radius and the drop shadow, all as in the template and the Weight/WHOOP widgets.
- **Slow work** (HTTP, AI) runs off the UI thread: `[powershell]::Create()` plus `AddScript((Get-Content <script> -Raw))`, polled by a `DispatcherTimer`. See `StartReflect` in `gratitude-widget.ps1` or `StartFetch` in `whoop-widget.ps1`.

## 4. Data
- Runtime state, caches and logs go in `data\` (`$WH_DATA`): `<key>.json`, `<key>.log`, or a `data\<key>\` folder.
- Personal records worth keeping for years go in `Documents\<Name>\` (`$WH_DOCS`), in plain CSV/JSON/Markdown, written atomically (`.tmp` then rename, keep a `.bak`), with mirrors in `data\<key>-backup` and OneDrive if it matters. The Weight widget's storage section is the model.
- Keys and tokens go in `secrets\` (`$WH_SECRETS`), never printed or logged. A one-time login goes in `<key>-login.cmd`/`.ps1` (see WHOOP, Ring).
- Nothing in `data\`, `secrets\` or Documents is ever committed.

## 5. AI (only if needed)
- `<key>-ai.ps1` builds an OpenAI-style body and calls `Invoke-AiChat '<caller>' $body <timeoutSec>`. It returns one hashtable, `@{ok=$true; ...}` or `@{ok=$false; err=...}`. Add the caller to `callers`.
- Use `response_format=@{type='json_object'}` and "Reply with STRICT JSON only" for structured output. Images go in `image_url` parts (see `physique-ai.ps1`). Never send `temperature`/`top_p`/`top_k`.
- If it could run often, add a per-caller cap in `hub\ai-config.json` → `per_caller_daily_usd` and tell the user. Never raise the global caps without the user's OK.

## 6. Bot tools (`tools.mjs`)
- Export `tools` (built with `tool(name, description, properties, run, required)` from `hub/lib.mjs`) and `labels` (`{ tool_name: 'Short switch label' }`).
- Name tools `<key>_<verb>` (`sleep_history`, `sleep_log`). Start every description with `"<Name> widget"` and say when to use it; Claude routes on these descriptions.
- `run(args, chat)` returns a plain object: `{ ok: true, ... }` or `{ ok: false, error }`. Never claim success without checking.
- **Reads**: read the same files the widget reads (`readJson`, `rd`, `csvRows` from lib).
- **Writes**, one of two ways:
  1. Write the file in exactly the widget's format (`atomicWrite`, same mirrors), then `await hooks.reload?.('<key>')`. Weight and Gratitude do this. Say in a comment which PowerShell function it mirrors.
  2. Send a command the running widget carries out, like Meal's `mealCmd` (`data\meal-cmds\*.cmd.json` → `*.result.json`). Use this when the widget owns tricky state.
- AI inside a tool: `runPs(<script>, [args])` runs a widget's PowerShell AI script and returns its hashtable.
- Helpers in lib: `log`, `esc`, `strip`, `scrub` (redact secrets from errors), `isoLocal`, `dayCT`, `isDay`, `addDays`, `DAY()`/`STR()` for parameters, `hooks.send(res, chat)` to post a photo/message to Telegram.
- Optional: a Telegram slash command goes in `dispatch` and `HELP` in `hub/bot.mjs`, with its handler (`h<Name>`) exported from `tools.mjs`. An alert setting goes in `hub/rules.mjs` (DEFAULTS + `clean`) and in the panel's `ALERTS` list. Only add these if the user asks; plain-language messages already reach the tools.

## 7. Docs and the widget's skill
- `AGENTS.md` → Layout: add `` `<key>` `` to the widget list. Add any new data or secrets files to the "Data and secrets" lists.
- `README.md`: add a row to the widget table (Widget, `widgets/<key>`, startup "hub", what it shows, data).
- `.claude/skills/<key>-widget/SKILL.md` from the template. Fill in every section from what you built: data formats, which PowerShell function each tool mirrors, gotchas. Its description should name the widget and what it covers, so it triggers on "the <Name> widget".

## 8. Check it
1. `node hub\check-widgets.mjs`: no errors. It checks the manifest, the entry script's IPC/layout/pin keys, AI callers, tool names, descriptions and labels, docs and the skill.
2. Syntax: `node --check widgets\<key>\tools.mjs`. For each `.ps1`: `powershell -NoProfile -Command "[void][scriptblock]::Create((gc <file> -Raw))"`.
3. `powershell -NoProfile -STA -ExecutionPolicy Bypass -File widgets\<key>\<key>-widget.ps1 -preview`, then open `data\<key>-preview.png` and look at it.
4. Restart the hub (`AGENTS.md` → Start / restart). The registry is read only at hub start. Then `GET /api/widgets` should show `<key>` running and visible; hide and show it through `/api/widgets/<key>/hide|show`; check `data\<key>.log`, `data\<key>-crash.log` and `data\hub\bot.log`.
5. If it has tools: `GET /api/bot` lists its group, and the Bot tab shows its switches. One `node hub\bot.mjs test "<message>"` (from PowerShell) exercises a tool end to end, but it spends real AI money, so tell the user before running it.
6. Before committing: AGENTS.md "Verify" step 5 (no data/secrets/personal content staged).
