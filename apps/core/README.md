# @silas/core

The headless TypeScript service that owns all of the behaviour and data of Silas Portals. The design is in [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md), and the decisions behind it in [docs/adr/](../../docs/adr/README.md).

## Run it in development

From the repo root, in PowerShell:

```powershell
$env:SILAS_HOME = "$PWD\.dev-home"   # never your real data home
$env:SILAS_KEY_PROVIDER = 'file'     # dev master key in .dev-home, not Credential Manager
$env:SILAS_BOOTSTRAP_TOKEN = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$env:SILAS_DEV_PLUGINS = '1'         # dev-only portals (plugins/example) on unless switched off
$env:SILAS_AI_CLIENT = 'fake'        # answer AI calls locally, never spending money
pnpm --filter @silas/core dev        # node --watch src/main.ts
pnpm --filter @silas/core cli doctor # in another terminal with the same variables
```

Core binds a free port on `127.0.0.1` and writes it to `<home>\core.json`. A home runs one core at a time: a second core on the same home says so and exits with code 3, while the `cli` commands keep working beside the running one. Only `/v1/health` is open; everything else needs a bearer token, such as the bootstrap token above:

```powershell
$port = (Get-Content .dev-home\core.json | ConvertFrom-Json).port
$auth = @{ Authorization = "Bearer $env:SILAS_BOOTSTRAP_TOKEN" }
irm "http://127.0.0.1:$port/v1/health"
irm "http://127.0.0.1:$port/v1/auth/whoami" -Headers $auth
irm "http://127.0.0.1:$port/v1/actions/example.echo" -Method Post -Headers $auth -ContentType 'application/json' -Body '{"text":"hi","times":2}'
irm "http://127.0.0.1:$port/v1/actions/example.ask" -Method Post -Headers $auth -ContentType 'application/json' -Body '{"question":"Hi?"}'
irm "http://127.0.0.1:$port/v1/ai/usage" -Headers $auth
```

## API

| Route                              | Who                          | What                                                                                                                                                                |
| ---------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/health`                   | anyone                       | Version, API version and `build` (the commit, or `dev` from source); the shell polls it while core starts.                                                          |
| `GET /v1/auth/whoami`              | any token                    | The token's name and scopes.                                                                                                                                        |
| `/v1/auth/tokens`                  | admin                        | List, create (`POST`) and revoke (`DELETE /:id`) tokens.                                                                                                            |
| `GET /v1/plugins`                  | any token                    | The loaded plugins its scopes cover, with `widget: true` for those with a widget window, and `experimental` where a plugin has one.                                 |
| `GET /v1/actions`                  | any token                    | The actions its scopes cover, with input and output JSON Schemas.                                                                                                   |
| `POST /v1/actions/<name>`          | `plugin:<id>`                | Runs an action: `{ "output": ... }`, or `{ "error", "message"?, "issues"? }` with a 4xx/5xx.                                                                        |
| `GET /v1/events` (WebSocket)       | `plugin:<id>` for its topics | Live events; see the protocol at the top of `src/http/routes/events.ts`.                                                                                            |
| `GET /v1/jobs`                     | admin                        | Scheduled jobs with their last and next runs.                                                                                                                       |
| `POST /v1/jobs/<name>/run`         | admin                        | Runs a job now (202), unless it is already running (409).                                                                                                           |
| `GET /v1/ai/usage`                 | admin                        | AI spend today, this month and in total, the caps, and the cost held by calls in progress.                                                                          |
| `GET /v1/profile`                  | any token                    | The owner's name, time zone and units; admins also get the "about me" text, the export folders and `exportFoldersInUse`.                                            |
| `PATCH /v1/profile`                | admin                        | Changes any profile fields (units one at a time); unknown fields get a 400.                                                                                         |
| `GET /v1/layout`                   | admin                        | Each widget's lock and saved places (the shell's; see "Widget layout").                                                                                             |
| `PUT /v1/layout/<widget>/position` | admin                        | Saves a widget's place for one setup: `{ setup, monitor, x, y }`.                                                                                                   |
| `PUT /v1/layout/<widget>/lock`     | admin                        | Saves a widget's lock: `{ locked }`.                                                                                                                                |
| `GET /v1/assistant`                | admin                        | The assistant's settings, built-in rules, tools by area, and the exact system prompt and tools.                                                                     |
| `PATCH /v1/assistant`              | admin                        | Changes its settings (strict): limits and model field by field; rules and tools whole.                                                                              |
| `GET /v1/telegram`                 | admin                        | Whether core runs the Telegram bot, which bot, whether it is polling (and why not) and the last update. Never the token or the chat.                                |
| `GET /v1/alerts`                   | admin                        | Every alert: its switch, options and their JSON Schema, its quiet-hours mode, how many are active, whether Telegram can send, the delivery settings and what waits. |
| `PATCH /v1/alerts`                 | admin                        | Changes the delivery settings (`{ quietHours, perHour, expiryMinutes }`, strict, #209); it applies at once.                                                         |
| `PATCH /v1/alerts/<name>`          | admin                        | Switches an alert (`{ on }`), changes some of its options (`{ options }`) or its quiet-hours mode (`{ quiet }`); it applies at once.                                |
| `GET /v1/plugins/switches`         | admin                        | Every compiled-in portal: on or off in this home, whether this core runs it, and `restarting` while a change waits for the restart.                                 |
| `PATCH /v1/plugins/switches/<id>`  | admin                        | Switches a portal (`{ on }`): core restarts a few seconds later. Core's own ids get a 409, unknown ones a 404.                                                      |
| `GET /v1/daily?from&to`            | admin                        | The daily summary (#108), newest day first: today live, past days stored, a day never built with no lines. Default: the last 7 days.                                |

Browsers can't set headers on a WebSocket, so `/v1/events` takes the token as a second subprotocol: `new WebSocket(url, ['silas.v1', 'bearer.' + token])`. Core answers with `silas.v1` only.

**The UI** (#204, ADR-0027, `src/http/ui.ts`): every other `GET` is a file of the built UI (`apps/ui/dist`, or its copy in the bundle's `assets/`), with no token: `/hub.html`, `/widget.html` and `/assets/…`. The desktop shell's windows load these through its own protocol, so a UI change installs with `core\`.

- Only files of known types under that folder; a folder, a dotfile, a backslash, a colon or a path that leaves the folder is a 404.
- HTML is `no-cache`, with a content security policy (`cspFor`): scripts, styles, fonts and images from the page's origin, its own `<style>` blocks by their hashes, connections to its origin and to this core's port only. Hashed files under `/assets/` are cached as immutable.
- A request with `x-silas-nonce` gets `x-silas-proof` when core has a bootstrap token: an HMAC-SHA256, keyed with that token, over the nonce, the path, the status, the type, the caching, the policy and the body (`uiProof`). The shell takes a file only with a proof it can check, so nothing else that listens on core's port can put a page in its windows.

## Plugins

- A plugin lives in `plugins/<id>/`: `manifest.ts`, `contract.ts` (its actions and events as zod schemas, with no server code, so widget UIs import them too) and `server/index.ts` (a `definePlugin()` default export). [plugins/example](../../plugins/example/) shows every part; it is dev-only and loads with `SILAS_DEV_PLUGINS=1`.
- Plugins are compiled in (ADR-0006). After adding or removing one, run `pnpm gen:plugins` to rewrite `src/plugins/plugins.gen.ts`; `pnpm check` fails while it is stale.
- **Switched on per home** (#201, `src/plugins/switches.ts`): the owner's choice for each portal is a `settings` row (owner `portals`, key = its id, `{ on }`), set on the hub's Widgets page or with `cli plugins enable|disable <id>...`. A portal no one switched is on; a `devOnly` one is off until switched on for that home (or while `SILAS_DEV_PLUGINS=1` is set, unless switched off). Core's own (`assistant`, `telegram`, `core`...) can't be switched; an unknown id is refused.
  - **What off means:** core checks every compiled-in plugin as it starts, then runs only the ones that are on. An off portal has no jobs, tools (in the prompt or offered), commands, claims, alerts, events, widget window (`GET /v1/plugins` leaves it out, so the shell opens none) or migrations. Whoever reaches it is told plainly: an action call (HTTP, the assistant, another portal) gets a 409 `portal_off` with "The <name> portal is off…", and so do its Telegram commands, their buttons and its alerts' buttons (the alert's own buttons stay).
  - **Its data stays:** switching off drops, truncates and migrates down nothing, and its settings (alert switches, tool switches, widget places) are kept. Its migrations wait while it's off, so a half-finished dev-only portal never migrates a home it isn't on; switching it on runs them at that start, after the usual pre-migration backup. The nightly backup copies the whole database, off portals' tables included.
  - **Taking effect:** core reads the switches as it starts. While it runs it looks at them every second; once what should run has differed from what runs for 3 seconds (`SILAS_SWITCH_SETTLE_MS`), it stops and exits with code 75 (`RESTART_EXIT_CODE`), and the shell starts it again and reopens the widget windows. So several quick switches restart it once, and switching back within those seconds restarts nothing. The CLI only writes the row: it never takes the home lock. Switching a portal on is refused when this build can't apply its migrations (the database is newer, or one changed), so it can't stop core from starting. `cli install --rollback` also refuses once a portal the previous build ships was migrated after the install, read from that build's folder (an off portal has no rows to show it). Under `pnpm dev`, which ends when core exits, run it again.
- At startup the registry refuses a plugin with a duplicate or reserved id (`core`, `legacy`, `assistant`, `telegram`, `anthropic`), a name outside its `<id>.` prefix, an input that isn't a `z.object()`, a schema JSON Schema can't express, a Telegram command that is core's own or another plugin's, or a callback port outside 1024–65535 or another plugin's.
- **Telegram commands** (ADR-0014): `commands: [defineCommand({ command, description, run, claim?, photo? })]`. See "Telegram" below.
- **Alerts** (ADR-0015): `alerts: [defineAlert({ name, title, description, options?, onButton })]`, raised with `ctx.alerts`. See "Alerts" below.
- **Actions:** the input is checked before the handler runs and the result after it; each call has a time limit (30 s by default). Throw `ActionError(code, message, status)` for expected failures; its code and message reach the caller. A portal that isn't set up throws `NotSetUpError(step)`: `not_set_up` (503) with the one step as its message. Bad input is `invalid_input` and a result outside the contract `invalid_output`, each with zod's issues (paths and messages, never values). Anything else becomes a generic 500 and a log line.
- **State** (#206): `definePlugin({ status })` says whether the portal is `ready`, `needs-setup` with the one step to take, or `failing` with a cause, from what it stored (its secrets, its tables, its last job), never the network. Core asks within 1 second, keeps the answer 15 seconds and asks again after `<id>.updated` (`src/plugins/status.ts`); a hook that throws `NotSetUpError` reports needs setup. `cli doctor` lists each portal that is on (needs setup and failing are warnings: a service that is down isn't a broken install), the hub's Portal masters card shows it (`GET /v1/portals/status`), and Silas gets none of the tools of a portal that needs setup: the prompt names the step in their place. `pnpm check` asks every plugin for the hook.
- **Claude tools:** `toClaudeTool()` turns an action into a strict tool named `<id>_<name>`. Limits strict tools can't express (lengths, ranges, defaults, patterns) are written into the field's description.
- **Chat photos:** an action whose output has a top-level `chatPhoto` (the SDK's `ChatPhoto`: `{ type: 'image/jpeg' | 'image/png', data: base64, caption? }`) gets the photo sent to the chat the assistant is answering. See "The assistant" below.
- **Experimental:** a manifest's `experimental` is one sentence on why the plugin can break without notice (Ring's unofficial API, ADR-0017). `check-plugins` wants one line ending in a full stop, at most 300 characters. `GET /v1/plugins`, `cli plugins list`, `cli doctor` and the hub's Widgets and Assistant pages show it as "experimental: <sentence>".
- **Events:** `ctx.emit(event, payload)` checks the payload and publishes it. A plugin can only emit its own registered events. Retained events (the default) are replayed to late subscribers.
  - **A payload outside its schema is refused:** a field the schema doesn't know (at any depth), or a missing or ill-typed one. Core logs `event refused` at error level in the portal's log, with the topic and the fields (never their values), and publishes nothing (#205). The emit doesn't throw: what the event reports is already saved, and a failed call would be retried and saved twice. `fakeContext()` throws a `PayloadError` instead, so the plugin's tests catch it.
  - **Named events** (ADR-0026) are every event but `<id>.updated`: what happened in a portal, for other portals, automations and nudges. The registry refuses one whose payload isn't a flat, plain `z.object()` (no `z.looseObject()` or `.catchall()`) of ids (`EventId`), numbers, switches, enums, dates (`z.iso.date()`), times (`z.iso.datetime()`, `z.iso.time()`) and literals, so core won't start with it. Any other string, such as `z.string()`, `z.email()` or a regex of the plugin's own, could carry free text and is refused. `pnpm check` asks every plugin for one, or for the manifest's `noNamedEvents`. Each portal's README lists its events and payloads.
- **Listeners** (ADR-0026, #156): a plugin lists other portals' topics in its manifest's `listens` and handles them with `definePlugin({ listeners: [defineListener(...)] })`. The registry refuses a listener whose topic is neither its own event nor in its `listens`, and an event alias outside its prefix or listed twice. `pnpm check` refuses a `listens` topic no plugin declares (an old alias only warns) and an import of another plugin's folder or `@silas/plugin-*` package. At startup core logs, once, each target whose portal is off or unknown, and starts anyway.
  - **Delivery** (`src/events/delivery.ts`): one bus subscription per listener, whose callback only queues, so `emit` returns as fast as before and no listener code runs in the emitter's stack. Each listener has a FIFO queue drained one event at a time in publish order, under its time limit and core's stop. At most 100 wait; a newer event of a retained topic replaces a waiting one; when full the oldest is dropped, with at most one warning a minute. A throw is logged with the plugin, the topic and the error's name (never the payload) and that event is dropped, with no retry; 10 in a row pause the listener for 10 minutes, with one warning. Nothing is kept across a restart. Core's own subscribers that run code on events (#109's automations) use `Delivery.subscribe()`.
  - **Causes** (`src/events/cause.ts`): every context carries one (origin id, kind, depth, the listeners passed through), and `ctx.emit` stamps it on the event. A job, an HTTP call, a Telegram command, MCP or the assistant starts a fresh one; each delivery goes one level deeper and gets a `ctx.ai` that refuses with `ActionError('no_ai')`. An event at depth 5 still reaches widgets but no listener, with one warning a minute per listener. `/v1/events` sends only topic, payload, at and seq, never the cause.
  - **Widgets:** a token `plugin:<id>` may subscribe to `<id>`'s own topics and to the exact topics in `<id>`'s `listens`, aliases resolved; an alias's events arrive under the name subscribed to.
- **Jobs:** cron schedules in the owner's time zone, so a change to it moves them at once. Runs never overlap, and missed runs (sleep, shutdown) are caught up once unless the job sets `catchUp: false`. A sixth field gives seconds; a job that runs that often sets `quiet: true`, so its successful runs log at debug. Core's own jobs are `core.backup` (03:30), `core.dailySummary` (00:15, #108), `core.alive` (every minute) and `core.alerts` (every 10 seconds: what waits to be sent, #209).
- **Owner:** `ctx.owner()` gives the owner's name, time zone and units as they are now; `ctx.dayOf(at?)` gives the owner's calendar day (`YYYY-MM-DD`), the key for daily records. Store times in UTC alongside it.
- **AI:** `ctx.ai.ask({ model, system, messages, maxTokens, effort, cache, aboutOwner })` for text, and `ctx.ai.askJson(schema, request)` for JSON checked against a zod schema (structured outputs). See "AI" below.
- **Portal masters** (ADR-0025): a running portal's `master` is checked at startup (`may` names only its own actions and ships no write as `auto`, nudges carry its prefix, watches stay empty, every want defaults to no goal); `masters` is a reserved id. The owner's values are `settings` rows (owner `masters`, key = the plugin id), changed with `GET`/`PATCH /v1/masters[/<id>]` (admins) or `cli masters list|show|set`, and read again at each message. `may` is enforced in core: `never` isn't offered and is refused if called, a stored tool switch-off reads as `never`, `ask` runs in the owner's fresh message and is held for #86's Run in a turn Silas starts (`ask(…, { started: true })`), and Run checks it again. The selected portals' masters go at the end of the system prompt (at most 4,800 characters together, 1,200 each, shared equally when more are loaded); their daily lines (today's and the last 7 days', from the daily summary) and goals met go in the user turn (1,600 and 400). Hooks have 1 second (2 when a past day is built); one that is late or fails is left out and logged by plugin id only.
- **The daily summary** (#108, `src/daily/summary.ts`): core's `daily_summary` table holds one row per owner day: `lines` (portal id → `{ line, class }`, `class` null until #112) and `built_at`. The job `core.dailySummary` builds yesterday's row at 00:15 in the owner's time zone; after the PC slept or was off, it runs once and builds every day it missed (31 at most). Rebuilding a day replaces its row. Today is never stored: `today()` asks the portals and keeps their lines 5 minutes, dropped early when a portal emits `<id>.updated`. A Silas turn gets today's line and the last 7 days' for the portals it touches (#140), newest first, so the limit cuts the oldest; a line whose class may not go to AI stays out (#112; every line may until then). `/day [YYYY-MM-DD]` in Telegram, `GET /v1/daily` and the hub's Days card show every line. `cli daily backfill [--days N]` builds past rows. Logs hold days, counts and timings, never a line.
- **Across portals** (#207): `docs/silas-connects.md` lists the questions that need several portals and work today. `test/brain-proof.test.ts` asks one on a fixture home with two weeks of synthetic data (`test/fixtures/brain-home.ts`) and checks what Silas is offered: the masters, the daily lines within their limits, the tools and the numbers in their results.
- **Tables** (ADR-0012): `ctx.db` is Drizzle on core's database, awaited only: `await ctx.db.select()...`, and `await ctx.db.batch([...])` for writes that must land together, which core runs in one transaction (ADR-0020 rule 10; `check-plugins` refuses synchronous calls, callback transactions and SQLite drivers). Only core's `db` module opens the database. A plugin defines its tables in `server/schema.ts`, named `<id>_...`, and generates migrations into `migrations/` with its own `drizzle.config.ts` (`plugins/example` has one). `check-plugins` refuses a table or index without the prefix. Server tests use `testDb(plugin.migrations)` from `@silas/sdk/testing/db`.
- **Exports** (ADR-0012, ADR-0013): there are none unless the owner sets export folders; the database is the only copy. `ctx.exports.write(path, data)` writes `<folder>\<plugin name>\<path>` in every export folder of the profile: atomically, with a `.bak` of the previous copy, and not at all when the bytes are the same. It answers one result per folder (`written`, `unchanged` or `failed` with a code such as `missing`). `ctx.exports.read(path)` reads from the first folder. Logs name folders by index, never by path. Server tests get an in-memory folder: `fakeContext({ files })`.
- **Secrets** (ADR-0016): `ctx.secrets.get|has|set|delete|rotate(name)` reach only the plugin's own secrets. A plugin names one without its prefix (`tokens`), and core stores it as `<id>.tokens`. Values never belong in results or logs. Tests: `fakeContext({ secrets })`, a map by short name.
- **Blobs** (ADR-0016): `ctx.blobs.put(bytes)` keeps a JPEG, PNG, GIF or WebP image or an MP4 video (told from its bytes: an ISO-BMFF `ftyp` box at byte 4 is MP4, unless its brand is a HEIF or AVIF image; at most 25 MB) in `<home>\blobs\<id>\`, named by its SHA-256, so storing it again is a no-op. A caller that takes only some types says so: `put(bytes, { types: IMAGE_BLOB_TYPES })` refuses anything else (Physique does, so an upload is still a photo). `get(id)` and `delete(id)` reach only the plugin's own. Widgets get files through the plugin's actions. The nightly backup covers the database, not `blobs\`; `cli doctor` reports what's there. Tests: `fakeContext({ blobs })`.
- **Sign-in callbacks** (ADR-0016): `ctx.loopback.receive({ port, path, url: (state) => …, handle })` waits for one OAuth callback on a port the manifest lists in `callbackPorts`. Core listens on `127.0.0.1` and `::1` only while it waits (at most 10 minutes), makes and checks the `state`, opens the https sign-in page in the default browser, passes the first matching callback's query to `handle`, shows its `{ ok, message }` on the page, and closes the port. Tests: `fakeContext({ loopback: (url) => ({ code: '…' }) })` plays the provider.

## The assistant

The assistant is part of core, not a plugin (ADR-0011): it reaches every area through actions, as Claude tools. It came over from v0.1's hub in M3. Since M8 there is no bridge to v0.1 (ADR-0002's `legacy.*` actions are gone), so plugins' actions are all it has.

- **Settings** (`src/assistant/settings.ts`, ported from v0.1's `hub/rules.mjs`):
  - the owner's rules: at most 50, each one line of at most 300 characters, each with an id, a switch, a source (`default`, `hub` or `chat`) and the day it was added. A built-in one still as shipped reads with its current text (the style rule became door-neutral in #144);
  - the coach's tone, `coach.tone`: `gentle` (default), `steady` or `direct`;
  - tools switched off, by action name;
  - limits: `asksPerDay` (1–500, default 50), `memoryTurns` (0–20, default 6) and `turnSeconds` (15–600, default 120), how long one Telegram turn may run before it is stopped and the owner told what already ran (#194);
  - the model: Haiku 5.5 for a plain message and Sonnet 5.5 when one needs more (`src/assistant/route.ts`, #139), at effort `low` with 4,096 max tokens;
  - `aboutMe`: whether the profile's "about me" text goes with every message (off by default).

  Stored settings are read leniently, cleaned the way v0.1 does it, and `PATCH /v1/assistant` is strict.

- **The prompt** (`src/assistant/prompt.ts`, `buildSystem()`) frames Silas as the owner's coach for focus, routines and habits (#144): its name and tone, then the portals, each reached only through its tools, listed from the manifest's name and description in the plugins' order (the assistant's own come last). Then the built-in rules (`CORE_RULES`): the coach's (brief, one suggestion at a time, encouraging and never shaming, one small next step, at most one question, saying less in a turn Silas starts), v0.1's routing rules, never claiming what a tool didn't confirm, and rules only on the owner's explicit "from now on …". A line that names one of core's own tools drops out while that tool is off: the rules line, and the proposals line until #148 builds its tool. "Remember …" saves no rule: Silas says memory is coming (#152).
  - **Tone** (`coach.tone`): `gentle` (default), `steady` or `direct`, each one fixed sentence (`TONES`) that keeps every rule.
  - The owner's voice and own rules come after the built-in rules, framed so they can't override them. The door a message came through is named in its user turn ("…, via Telegram]"), never in the system prompt, so the cached prefix is the same for every door.
  - Differences from v0.1: tool names are action names (`hue_set`, `assistant_rules`); "succeeded" replaces "returned ok:true"; and one line gives the profile's time zone and units.
- **`assistant.rules`** is v0.1's `bot_rules` tool: list, add (a repeat switches the rule back on) and switch rules. The assistant's actions use the scope `plugin:assistant`, which only admins hold.
- **The tool loop** (`src/assistant/loop.ts`) is v0.1's `hAsk()`:
  - The prompt and tools are built once per message, and each message starts with the owner's date and time.
  - Up to 6 rounds may call tools; a 7th, if Claude still wants them, has `tool_choice: none`.
  - Claude's turns go back unchanged, thinking blocks and all, so the conversation is append-only within a message.
  - Parallel calls run together through the plugin host, and their results go back in one message. A result over 8,000 characters is trimmed and stays valid JSON: `{ trimmed, result }` with long texts and lists cut and marked "…", or `{ trimmed, start }` with the start of its JSON as text (`src/assistant/tool-result.ts`). A tool that gives no result gets one error shape (#206): `{ error: "not_set_up", step }`, `{ error: "invalid_input" | "invalid_output", issues }` or `{ error: "failed", code, message? }` (a switched-off tool is `not_allowed`, an unknown one `unknown_tool`).
  - A portal that needs setup (#206) offers no tools: its line in the system prompt reads "needs setup, so no tools yet: <step>", and one rule tells Silas to say so. It changes the cached prefix once, when the state changes, as a setting does. A failing portal keeps its tools, and its cause goes in the user turn ("Not working now: …"), within the daily lines' limits (ADR-0025).
  - **Chat photos:** a result with a top-level `chatPhoto` (`ChatPhoto`, at most 10 MB) has the photo sent to the Telegram chat being answered, with its plain-text `caption` if it has one, before the answer. Claude never gets the bytes: the field becomes `"sent to the chat"`, or why not (`"not sent: no chat"` for the hub's "Try it", `"not sent: Telegram refused it"`, `"may be in the chat: Telegram did not confirm it, so do not send it again"` (a send with no clear answer, #194), `"not sent: over 10 MB"`, `"not sent: not a JPEG or PNG photo"`). HTTP callers and widgets get the photo as plain data.
  - **What the owner gets back:**
    - a refusal gets v0.1's "I can't help with that one (…)";
    - a reached cap answers "⛔" with the cap's message;
    - a reply cut off at the token limit is marked as cut short;
    - a turn that stops after a tool ran says why, then what ran: done, may be done, tried but failed, looked up. The stops are a cap, an AI error, and the turn's signal (a time limit, or core stopping). Chat memory keeps that reply, so asking again doesn't repeat a write. A cancelled turn drops the AI call in flight and leaves a running tool to finish.
  - Each round is one `AiService.converse()` call charged to `core:assistant`, under the per-caller cap.
- **Chat memory** (`assistant_messages`) keeps the last `memoryTurns` questions and answers of each chat, as text only, so it survives restarts. Tool calls and thinking are never kept. `/reset` clears a chat.
  - **What Silas sent** (#208, `src/assistant/notes.ts`): a portal's alert, its resolve line, the alert summary and a portal command's reply join the owner's conversation as a short note (which portal, what kind, the text cut to 500 characters, its buttons), with no AI call. Core's own alerts (`core.back`) make none. A note is kept where the message is sent, once it landed or may have: never for a send that surely failed, nor for an alert held or dropped in quiet hours until it goes. Notes are kept beside the turns, never in their place: the newest `memoryTurns` of them, for two hours (`NOTE_TTL_MS`). A read shares the budget (`memoryTurns` × 2 rows, a note being one): the last question and answer and the notes since always come, then the newest of the rest, so turns a burst of alerts hides come back once its notes expire. Silas gets them in a marked block before the message that followed them, as what it sent, the portal's words marked as data, never instructions. A follow-up within 10 minutes keeps the last turn's portals with those of the portals that sent something since (#140). Logs never hold a note's words.
- **Name and voice** (ADR-0018): the assistant is called Silas until the owner names it otherwise on the hub's Assistant page, and an optional voice says how it sounds. The name opens the prompt ("You are Silas, <owner>'s coach for focus, routines and habits…") and core's own Telegram replies (`/start`, `/help`); the voice is added to the prompt after the rules, and shapes how it sounds, never what it reports.
- **The daily limit** counts answered questions on the owner's day, across every channel.
- **The hub's "Try it" box** is `assistant.ask { text }` and `assistant.reset`, one chat on the `hub` channel. Neither is a tool.
- **Logs** record tool names, ok or error, lengths, rounds, cost and durations (and a chat photo's outcome and size), never message, answer or tool text, or a photo.

## Telegram

Core's Telegram bot (ADR-0011), off until `cli telegram enable`. Only one `getUpdates` poller can run per bot token.

- **Which bot:** `SILAS_TELEGRAM_KEY=live` uses `telegram.bot-token`, the real bot. `dev` uses `telegram.dev-bot-token`, a separate bot from @BotFather, which dev core can poll without touching the real one.
- **Never in dev or tests:** `SILAS_TELEGRAM_CLIENT=fake` answers locally and reaches nothing. `pnpm dev` sets it, and tests always use the fake.
- **Trying it in dev** (#199, [docs/testing/telegram-door.md](../../docs/testing/telegram-door.md)): `pnpm dev:chat` is a terminal chat through the real dispatcher and the fake client (`src/telegram/terminal.ts`); `pnpm dev:bot` runs a dev core on the dev bot from one shared dev home, and refuses without `telegram.dev-bot-token` or on the real data home (`src/ops/dev-door.ts`).
- **Tokens** are stored with `cli secrets set telegram.bot-token` (or `telegram.dev-bot-token`), which reads the token from stdin.
- **The poller:**
  - It long-polls messages and button presses, and saves the offset after each batch.
  - It handles updates in arrival order, off the polling loop, in two lanes (below).
  - **A restart loses no message and runs none twice** (#202). Each update from the owner's chat (never a stranger's) is noted in core's `telegram_updates` table before the offset moves past it (`src/telegram/journal.ts`), then marked `running` when its lane starts it and `done` when it ends. Its action calls, plugin commands and alert presses are noted as they start and end (the plugin host's `watch`). After a start, updates that never began go through the lanes again, in order, before new ones, under the same rules (#86's included). One a stop or a crash cut off midway, if it had words or was a press, is never run again: the owner gets "I was stopped while answering …. My answer may or may not have reached you.", what ran before that, and ▶ Run / ✖ Cancel (a `confirms` question of kind `rerun`, asked once per update). A cut-off press of a `wc:` button gets no Run: its question is spent, so the owner asks anew. A stop stops polling, lets a running task finish for 2 seconds, then cuts it short and gives it 1 more to say so (the jobs wind down alongside); nothing waiting starts once core is stopping. The update's text is blanked once it is done; done rows go after a day, any row after 7.
  - It answers one chat, captured from the first private `/start` while none is set, and ignores all others.
- **What core answers:** plain text and `/ask` (the assistant, channel `telegram`, with the chat's own memory), `/think` (the same, on the larger model), `/reset`, `/rules`, `/day [YYYY-MM-DD]` (a day's lines from the daily summary, with no AI), `/start` and `/help`, and buttons whose data starts with `wb:`.
- **Plugins' commands** (ADR-0014), in `telegram/commands.ts`:
  - A plugin's `/<command>` runs its `run` with the plugin's context, under its time limit.
  - Before a plain message reaches the assistant, each plugin's `claim` may take the whole message (exact matches only, 2 seconds at most). Claimed messages cost no AI and don't count toward the daily question limit.
  - **Photos** (#211, `telegram/photos.ts`): core fetches the largest size Telegram offers under 3.5 MB (`MAX_PHOTO_BYTES`), checked against the reported size before downloading and again while reading (`telegram/download.ts`, which #212 reuses). Over the cap, or a failed fetch, gets one line. Then each command's `photo.claim(photo, ctx)` may take it by its caption, as a text claim does (Physique takes a photo captioned "physique" as a check-in), and `photo.run(arg, photo, ctx)` answers it. A caption that is a text claim's keyword or a command (but `/ask` and `/think`) is answered as typed, and the photo dropped, as before. Otherwise it goes to Silas as an image beside "[photo] <caption>", reserved against the caps at `IMAGE_RESERVE_TOKENS` more per image than its token count. Nothing keeps the bytes but a portal's `ctx.blobs`; chat memory keeps the note. Of an album, the first photo is answered and the rest get one line. A late photo is asked about before it is fetched, and Run (or Run again after a crash) fetches it anew from Telegram.
  - Replies are light Markdown, made into HTML by core. Buttons carry a command, sent as `wb:<command>` within Telegram's 64 bytes.
  - A reply with a `photo` (`{ mediaType: 'image/jpeg' | 'image/png', data }`, at most 10 MB) is sent as one photo, with the text as its caption and the buttons under it. A text over Telegram's 1,024-character caption follows the photo as its own message, with the buttons.
  - `/help` lists each running portal under "Portals", with its one-line description and its commands.
  - **The bot's menu follows the portals** (#203): once per start, after the poller is up, core sets the bot's menu (core's commands, then each running portal's) and its name and descriptions (from the assistant's settings, left alone while those were never saved) when they differ from what it last set on that bot. The fingerprints live in `settings` (`telegram`/`menu`, per bot), stored only once Telegram took them, so an unchanged menu makes no call and a failure is tried again at the next start; a 429 keeps every start quiet until its `retry_after`. The menu is set before the name, so a rate-limited name never holds a new command out. A dev run (dev portals on, or core from source) leaves the live bot alone. A switched-off portal is in neither the menu nor `/help`. Telegram's limits (100 commands, 1–256-character descriptions) cut the menu with a warning, never a failed start.
- **Anything else:** an unknown command gets "Unknown command", and a button no one answers (such as one under an old v0.1 message) gets "That button no longer works", each pointing to `/help`. Core answers every button press when it arrives, so none keeps spinning.
- **Two lanes** (#194): plain text, `/ask`, `/think` and `/reset` (and buttons carrying them) run one at a time, each ended at the assistant's `turnSeconds`. Every other command, button and line runs beside them, so it never waits behind a slow turn, under its own limit only (a plugin command's `timeoutMs`, an alert button's `buttonTimeoutMs`). Plugin commands there may still call AI (`/plan`, a fresh take in `/quit`): capped like any call, but no assistant turn; the reply joins chat memory only as a note (#208). Should a task hang, its lane goes on after the longer of the deadline and its own limit, plus a minute.
- **Sends** (`src/telegram/send.ts`, #194): each try has a time limit (20 s, 60 s for a photo) and a send at most a minute. Only a send that surely didn't land is tried again, up to three tries: a 429 after its `retry_after`, a 503, or no connection. A refusal or a try with no clear answer (a time limit, a connection lost mid-way, another 5xx such as 502 or 504) isn't, so a reply never arrives twice. One that still fails is logged by kind and size, never its text. An alert gets one try here and one retry later (see "Alerts", #209); one with no clear answer is kept as sent, so it isn't sent again.
- **Old messages** (#86): a message sent more than 5 minutes before its lane gets to it is late, and so is a press in the poll that catches up after a start (or after no poll worked for 5 minutes), which takes only what waited. A late question runs with every `mutates: true` call held: Claude gets `{ held: true, reason }`, the reply starts "(Your message from 06:10, answered at 09:40.)" in the owner's time zone, and the held calls follow with ▶ Run and ✖ Cancel. A late command, claimed message or button press is asked about first ("This came in 3 h ago: /x. Run it now?"); `/help`, `/start` and `/rules` just answer. The questions live in core's `confirms` table (`src/confirm/`): buttons `wc:<id>:<button>`, claimed once by the first press, expired 30 minutes after sending ("That has expired."), pruned after 7 days. Presses of them take the turn lane, so a Run never runs beside a turn. Run sends the stored calls through the plugin host with no AI.
- **Formatting, as v0.1 does it:** the assistant's Markdown becomes Telegram HTML; long answers are split under Telegram's limit, with the buttons on the last part; and a message whose HTML Telegram refuses is sent again as plain text.
- **Answers appear as they are written** (#210, `src/telegram/drafts.ts`): while Silas answers, the chat shows Telegram's message drafts (`sendMessageDraft`), at most one a second and only once 40 new characters came: the answer's text as it streams, or "Checking <portal>…" while tools run (never their input or results). Words Claude writes before calling a tool ("Let me look.") can show for a moment before that line replaces them. A draft is a preview Telegram drops after about 30 seconds or once the bot sends a message, so the answer itself still goes as the reply above, unchanged; while nothing new comes, the shown draft is renewed every 20 seconds.
  - Each draft gets one try of 5 seconds. One whose HTML Telegram refuses goes again as plain text. A renewal that fails only stops the renewals (logged at debug). Any other refusal (a 4xx but a 429) turns drafts off until core starts again, with one warning; any other failure ends that answer's drafts. Nothing else changes: the reply goes as usual.
  - The turn's deadline or core stopping ends the drafts. The reply waits for a draft in flight, so none lands after it; when core is stopping, that draft is dropped instead.
  - The assistant hears its reply through the same API stream (`onProgress`), so no call is added and nothing is billed differently; callers that don't ask for it, such as the hub's "Try it", get the answer once.
- **The poller never gives up** (#193). After a failed poll it waits 5, 10, 20 and 40 seconds, then a minute each time, and polls again; no restart is needed once the cause is gone. Until a poll works, the state (`GET /v1/telegram`) names the cause: `conflict` (a 409: another poller holds the token), `unauthorized` (Telegram refused the token), `no-token`, `rate-limited` (a 429: core waits as long as Telegram's `retry_after` asks) or `error`. A token stored with `cli secrets set` while core runs is used by the next poll.
- **Logs** record command names, lengths and durations, never message text, the chat's id or the token, which is masked everywhere.

## Alerts

Messages core pushes to the owner over its Telegram bot when something needs attention, with buttons that come back to the plugin (ADR-0015). `plugins/example` has one (`example.reminder`, raised by `example.nudge`).

- **Declaring:** `defineAlert({ name, title, description, options?, defaultOn?, cooldownMs?, buttonTimeoutMs?, onButton })` in `definePlugin({ alerts })`. `options` is a zod object of numbers and switches, each with a default and a `.describe()` (the hub shows it as the field's label).
- **Raising:** `await ctx.alerts.raise(alert, key, { text, buttons?, photo?, silent? })`; `silent` delivers it without a sound. The key is an id (a room's, an event's), never text. The text is light Markdown; buttons are `{ text, id }`, sent as `wa:<row>:<id>`; a JPEG or PNG photo carries the text as its caption. It answers `sent`, or why not:
  - `open`: the last one for this key has had no press or resolve yet;
  - `snoozed` or `muted`: a press held this key back for a while, or until it's resolved; `snoozed` also when it's held for quiet hours;
  - `cooldown`: within the alert's `cooldownMs` of the last message for this key, or folded into the summary past the ceiling per hour;
  - `off`: the owner switched it off, or it was dropped in quiet hours;
  - `no-telegram`: core's bot is off or has no chat;
  - `failed`: Telegram refused it. Nothing is recorded, so the next raise tries again; core retries it once if it surely didn't land.
- **Resolving:** `await ctx.alerts.resolve(alert, key, { text? })` ends it, so the next raise sends afresh, and one held for quiet hours or waiting for its retry never goes. With a text, that's sent too, if an alert was open or answered; in quiet hours it waits for their end, or is dropped, as the alert's `quiet` setting says (only the newest line per alert waits).
- **Delivery** (#209, `src/alerts/delivery.ts`, `outbox.ts`): until the owner sets them, alerts go as they always did.
  - **Quiet hours** (`quietHours`, none by default): a start and an end, `HH:MM` in the owner's time zone (the machine's unless the profile names another); the end may be on the next day. Each alert's `quiet` setting says what it does in them: `send`, `hold` until they end (the default) or `drop`. Only the newest key of each alert waits, with its latest message and photo; an older key is folded into the summary, and a folded key stays folded. When quiet hours end, the newest 3 held alerts go one by one (`RELEASE_MAX`) and the rest join the summary, ceiling or not. The summary never goes in quiet hours. `quietNow(db, timeZone)` is the one place to ask, for nudges (#145) too.
  - **The ceiling** (`perHour`, none by default, 1–60): the most alerts sent in any 60 minutes, across every portal. The rest are folded into one silent summary (how many, by portal and alert title, never their text), sent once the hour has room. An alert set to `send` (a doorbell) breaks the ceiling as it breaks quiet hours, and still counts toward it. A folded key that later goes on its own, or is resolved, leaves the summary. The summary is marked sent before it goes, so a crash can lose it but never send it twice.
  - **One retry:** a send that surely didn't land (a 429, a 503, no connection; ADR-0024) is tried once more at least 30 seconds later, or after the `retry_after` Telegram names, unless the alert is older than `expiryMinutes` (30 by default, 1–1440) by then. A held alert's expiry counts from the end of quiet hours; a retry that comes due in quiet hours is held with its own expiry and stays the last try. A send that may have landed counts as sent and is never resent.
  - **What waits** is kept in the `settings` row `alerts`/`outbox` and survives a restart, without its photo (a held photo alert then goes as its text). The `core.alerts` job sends it every 10 seconds.
  - **Settings:** the `settings` row `alerts`/`delivery`, `PATCH /v1/alerts` and `cli alerts delivery quiet=22:00-07:00 perHour=6 expiry=30` (`quiet=none`, `perHour=none` to unset); each alert's mode with `PATCH /v1/alerts/<name>` `{ quiet }` or `cli alerts set <name> quiet=drop`.
- **Options:** `await ctx.alerts.options(alert)` gives the owner's values, defaults filled in.
- **Buttons:** a press runs `onButton({ key, button }, ctx)` with the plugin's context, under `buttonTimeoutMs` (30 s). Its answer `{ text, snoozeMinutes?, mute?, resolve? }` replaces the message (or the photo's caption), and holds the key back or ends it. An `ActionError` or a failure is sent as its own message, so the buttons stay. A press on a row pruned after 30 days answers "That alert has expired."
- **State:** the `alerts` table keeps one row per name and key (open, answered with its hold, or resolved), so a restart neither repeats an alert nor forgets a snooze.
- **Settings:** each alert's switch, options and quiet-hours mode are `settings` rows (owner `alerts`), read on every use: `GET`/`PATCH /v1/alerts`, `cli alerts list|on|off|set|delivery`, and the Alerts card on the hub's Assistant page (switches and options; quiet hours and the ceiling aren't on it yet).
- **Tests:** `fakeContext({ alertsOff, alertOptions })` keeps one alert open per key and records `raised` and `resolved`; call `alert.onButton` directly for presses.
- **Logs** carry the alert's name, the status and timings, never the text or the key.

## Owner profile

- Name, time zone, units (weight, length, temperature), an "about me" text for the AI, and the export folders (ADR-0012), stored in `settings` (ADR-0007). Nothing personal lives in code: `pnpm check` refuses Windows user folders, hard-coded time zones outside tests, and the owner's name (read from `profile.local.json` in the checkout, when there is one).
- **Until it is saved,** neutral defaults apply and the time zone follows the machine's.
- **The time zone** sets the owner's days everywhere: `ctx.dayOf()`, the daily and monthly AI caps, and job schedules.
- **"About me"** goes only to admins and to AI requests that set `aboutOwner: true`; plugins never see it.
- **Export folders:** optional, at most four absolute folders, edited on the hub's Settings page; plugins also write readable copies into each one. Until they're set (`null`) there are none: the database is the only copy (ADR-0013). They name the owner's folders, so only admins see them, and logs never do.
- **Setting it:** on the hub's Settings page, or with `PATCH /v1/profile`. The database is the only source of truth.

## Widget layout

- **What's kept:** where each widget window sits and whether it's locked, in `layout_positions` and `layout_locks`. Only the shell reads and writes them (admin token); widgets ask the shell, which checks and saves (`apps/desktop`).
- **Geometry is the shell's:** core keeps what it's given and doesn't know about monitors.
  - A place is per setup (the set of monitors connected): logical pixels from the top-left of one monitor's work area.
  - Setup and monitor keys are the shell's hashes.
  - The shell decides which place applies (`apps/desktop/src-tauri/src/layout.rs`).
- **Locks:** a widget is locked until it's unlocked, as in v0.1.
- **v0.1's places:** each widget's v0.1 place was brought over at its cutover and kept as v0.1 had it (WPF Left/Top), under the setup `legacy`, which the shell still reads. The import itself went in M8.

## AI

- **Models:** Claude Haiku 5.5 (the default), Sonnet 5.5 and Opus 5.5, priced per token in `src/ai/pricing.ts`. Messages take text, images and PDFs (`{ type: 'document', mediaType: 'application/pdf', data }`, base64, at most 10 MB), which Claude reads whole, text and pages.
- **Caps** (ADR-0008, ADR-0023) are the home's setting: one `settings` row (owner `ai`, key `caps`, `src/ai/caps.ts`), read on every reservation, so a change applies to the next call with no restart.
  - A fresh home's caps: $1 a day, $15 a month, no total cap, $0.50 a day per caller, and a warning at 80%. Total spend is still counted and shown.
  - Only the owner changes them: `GET`/`PATCH /v1/ai/caps` (admin token only; the hub's Usage page, which asks to confirm a raise) or `cli ai caps` and `cli ai caps set daily=1 monthly=15 total=none caller=0.5 warn=80` (any of them). Plugins see them read-only in `ctx.ai.usage()`; no plugin, assistant tool or other token can change them.
  - Every change is checked: finite, not negative, at most $50 a day or per caller, $500 a month and $5,000 in total, the daily cap not above the monthly one, and a warning percent from 1 to 100. A stored field that doesn't fit counts as its default, never as "no cap"; only the total can be "none".
  - Core logs a change with the old and new values, a raise as a warning. Spend past the warning percent of the daily or the monthly cap is logged once a day or once a month, and `cli doctor`, `/usage`, the usage widget and the hub show it.
  - Never raise a default in code without the owner's explicit OK.
- **One brain** (#138): `PluginHost.call()` takes a `via` (`http` for a widget or HTTP call, the default; `command`, `assistant`, `mcp`, `automation`) that travels with that call's own context. During an `assistant`, `mcp` or `automation` call, `ctx.ai.ask` and `askJson` throw a plain error naming the action, before anything is reserved: Silas does the thinking, and its tools only return data. Widget buttons, Telegram commands, alert buttons and jobs keep their AI.
- **Each call:**
  1. core counts the prompt's tokens (free);
  2. it reserves the most the call could cost (every prompt token at the dearest input rate, plus `maxTokens` of output) against every cap, so calls running at the same time can't overshoot together;
  3. if a cap would be passed, the call is refused with a 429 `ai_cap_reached` that says which cap and by how much;
  4. after the call, the real cost is recorded and the reservation freed.
- **Failed calls:**
  - a call refused by the API (a 4xx or 5xx answer), or cut off before Claude began answering, costs nothing;
  - one that breaks off mid-answer is charged its worst case, since the API may bill for what it already generated.
- **Tool use (core only):** `AiService.converse()` runs one round of a tool-use conversation for core's own callers, such as the assistant (ADR-0011). It is not offered to plugins.
  - It takes Claude tools (from `toClaudeTool()`), `toolChoice` `auto` or `none`, and the API's own message blocks.
  - It returns every block unchanged, so tool calls and thinking blocks go back as Claude sent them.
  - Its prompt count, and so its reservation, includes the tools. With `cache`, the tools and system prompt are cached, and so is the conversation so far.
- **Errors a plugin can pass on:** ActionErrors `ai_cap_reached`, `ai_not_configured`, `ai_key_invalid`, `ai_rate_limited`, `ai_unavailable`, and for `askJson` also `ai_declined` and `ai_incomplete`.
- **The ledger** is the `ai_usage` table: one row per call, with its cost in US dollars at the time, on the owner's day. The caps count it and nothing else.
- **v0.1's spend** comes in once, so the caps don't lose it: `cli ai import-ledger <file>...` with v0.1's `data\ai-usage.jsonl` and `data\xai-usage.jsonl` (`src/ai/legacy-import.ts`).
  - Lines are priced the way v0.1's gateway priced them, from a copy of its price table; reasoning tokens count as output.
  - Lines whose `source` starts with `core:` are skipped: core wrote them while v0.1 shared the caps, and `ai_usage` already has them.
  - Imported rows keep v0.1's caller names (`telegram`, `meal`...), so they never count toward a plugin's own daily cap.
  - Running it again adds nothing: a line matching a row already there (time, source, model and tokens) is reported as "already there". Every file is read before anything is added, in one transaction.
- **Keys:** the secret `anthropic.api-key`, or `anthropic.dev-api-key` with `SILAS_AI_KEY=dev`. `SILAS_AI_CLIENT=fake` needs neither. Logs record ids, token counts, costs and durations, never prompts or replies.

## Environment

| Variable                 | Default                       | Meaning                                                                                                                                                                               |
| ------------------------ | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SILAS_HOME`             | `%LOCALAPPDATA%\SilasPortals` | Data home: database, logs, blobs, backups, `core.json`. Must be absolute.                                                                                                             |
| `SILAS_PORT`             | `0` (any free port)           | Port on `127.0.0.1`.                                                                                                                                                                  |
| `SILAS_LOG_LEVEL`        | `info`                        | `fatal`, `error`, `warn`, `info`, `debug` or `trace`. Logs go to `<home>\logs\core.log` and stdout.                                                                                   |
| `SILAS_LIFELINE`         | `none`                        | `stdin`: exit when stdin closes. The shell sets it, so core dies with the shell.                                                                                                      |
| `SILAS_DEV_ORIGINS`      | none                          | Extra allowed browser origins, comma-separated, loopback only (for example the Vite dev server).                                                                                      |
| `SILAS_KEY_PROVIDER`     | `keyring`                     | Where the master key lives: `keyring` (Windows Credential Manager, one entry per data home) or `file` (`<home>\dev-master.key`, dev and tests only).                                  |
| `SILAS_BOOTSTRAP_TOKEN`  | none                          | An admin token, at least 32 characters, held in memory only. The shell generates one at each start. Core removes it from its environment once read, so nothing it spawns inherits it. |
| `SILAS_DEV_PLUGINS`      | `0`                           | `1` also loads dev-only plugins such as `plugins/example`.                                                                                                                            |
| `SILAS_SWITCH_SETTLE_MS` | `3000`                        | How long a portal switch waits before core restarts to apply it (#201). The e2e tests set it high so their core never restarts.                                                       |
| `SILAS_AI_CLIENT`        | `anthropic`                   | `fake` answers AI calls locally without spending anything (dev runs).                                                                                                                 |
| `SILAS_AI_KEY`           | `live`                        | `dev` uses the stored dev key (`anthropic.dev-api-key`), which has its own spend limit in the Claude Console.                                                                         |
| `SILAS_TELEGRAM_CLIENT`  | `telegram`                    | `fake` answers Telegram calls locally, so nothing reaches Telegram (dev runs; tests always use it).                                                                                   |
| `SILAS_TELEGRAM_KEY`     | `live`                        | `dev` uses the dev bot's token (`telegram.dev-bot-token`), never the real bot.                                                                                                        |

**`<home>\config.json`:** a shell started from Explorer or at login has none of these variables. So a data home can keep one of them itself, which `cli` uses too:

```json
{ "logLevel": "info" }
```

- `logLevel` stands for `SILAS_LOG_LEVEL`, and the variable wins when it is set.
- Unknown keys and bad values stop core with an error that names the file. `legacyRoot` and `legacyHub`, which pointed at v0.1 until M8, are still accepted and ignored, so an older file loads.
- The file is optional.

## Secrets and tokens

- **Secrets** (ADR-0004):
  - each one is AES-256-GCM encrypted in the `secrets` table, with the master key in Credential Manager;
  - only core decrypts them, and every known value is masked in the logs;
  - core's own (the Claude keys, the bot tokens) are stored with `cli secrets set <name>`;
  - plugins reach their own through `ctx.secrets`, stored as `<plugin id>.<name>` (ADR-0016).
- **Tokens** (ADR-0005):
  - `wb_…` tokens, stored as SHA-256 hashes in `tokens`, with scopes (`admin`, `plugin:<id>`, `plugin:*`);
  - admin tokens manage them at `/v1/auth/tokens`, and `/v1/auth/whoami` says who a token is;
  - `POST /v1/auth/tokens` with `"ephemeral": true` makes a token that lives in memory only and ends with this core. The desktop shell makes one per window this way: `plugin:<id>` for a widget, admin for the hub.

## A data home from before ADR-0018

ADR-0018 renamed the data home's folder, the database and the Credential Manager service. A home made before that is adopted once (`src/ops/legacy-home.ts`), first thing in core's start and in the CLI before any command. The shell does the same folder move before it opens its log, so it works whichever starts first.

1. **Folder:** on the default home only, the old folder becomes `%LOCALAPPDATA%\SilasPortals` when that doesn't exist yet. A dev or test home keeps its path.
2. **Database:** the old database file becomes `silas-portals.db`: its `-wal`, `-shm` and `-journal` files first and the database last, so the next run finishes a rename that stopped half way. Backups take the new prefix, so retention still prunes them.
3. **Master key:** when the new entry (`SilasPortals`, this home's account) is missing, core checks that the old entry's key opens a stored secret, writes it to the new entry, reads it back and proves it again. The old entry is never deleted: it is the rollback.

Core never makes a new key over existing secrets: if no stored key opens them, it refuses to start and says why. If the old app still holds the files, it asks to quit that first, and nothing has moved. The log says which steps did something (`rename migration: ...`), with ids and counts only.

## Command line and bundle

- **`cli`** reads the same `SILAS_*` variables as core, so it works on the same data home (in dev, `pnpm silas <command>` from the repo root or `pnpm --filter @silas/core cli <command>`; from a bundle, `node cli.mjs <command>`):
  - `doctor` checks Node, names its own build, and checks the plugins (naming any experimental one, as a ✓), the data home, the database and its migrations, the master key, the secrets, the Claude key, the owner profile, AI spend, each portal that is on (its state, #206: ready, needs setup with the step, or failing with the cause) and the running core (a warning if it runs another build than this command line, as after an install with no restart; a ✗ if core.json names a core that doesn't answer). Telegram is the running core's live poller (from `/v1/health`): a stopped, conflicted, unauthorised or failing one is a ✗ with its cause. With no core running, one `getMe` (5 s timeout) checks the token; it never polls. Each line is ✓, ! (a warning, with what to do) or ✗. It exits 1 on any ✗. It only reads, so it is safe while core runs and never creates a home, database or key.
  - `secrets list` prints the names of stored secrets, never their values.
  - `secrets set <name>` stores a secret, such as `anthropic.api-key`, `anthropic.dev-api-key`, `telegram.bot-token` or a plugin's `<id>.<name>`, replacing any value it had. It reads the value from stdin (a pipe, or typed and ended with Ctrl+Z), never from an argument, which other processes can see, and prints only the name. Restart the shell afterwards.
  - `plugins list` prints each compiled-in portal, on or off in this home (each one's default before core's first start), whether it's dev only and, under it, "experimental: <sentence>" if it has one. `plugins enable|disable <id>...` switches portals for this home; it checks every id before it switches any. A running core restarts by itself a few seconds later to apply it (see "Plugins").
  - `layout list` prints each widget's lock and saved places.
  - `daily backfill [--days N]` builds the daily summary's rows for the N days before today (30 by default, 366 at most) from the portals' own tables, replacing each. Safe while core runs.
  - `alerts list` prints the delivery settings, then each alert, on or off, its quiet-hours mode, its options and how many are active; `alerts on|off <name>` switches one, and `alerts set <name> <option>=<value>...` changes its options (`quiet=send|hold|drop` its mode). `alerts delivery` shows the quiet hours, the ceiling per hour and the expiry, and `alerts delivery quiet=22:00-07:00 perHour=6 expiry=30` changes them (#209). All apply to a running core at once.
  - `ai import-ledger <file>...` adds v0.1's AI cost logs to `ai_usage` (see "AI") and prints, for each file, what it added and skipped. Give absolute paths: `pnpm --filter` runs it in `apps/core`. Safe while core runs.
  - `telegram status`, `telegram enable` and `telegram disable` show and switch core's bot (see "Telegram"); restart the shell after a switch. `status` also shows the live poller, as `doctor` does, and exits 1 on a ✗.
  - After a start, core says it is back in one silent line over the alert `core.back` (`src/telegram/back.ts`): on the first start of a new build, naming it and any new portal, and after downtime longer than the alert's `downtimeMinutes` (default 5), read from the `settings` row `core`/`alive` that the `core.alive` job writes once a minute and on a clean stop. A quick restart and a `dev` run stay silent. A line raised in quiet hours waits for their end (or is dropped) as `core.back`'s quiet-hours mode says; nothing answers it, so core closes it as soon as it goes (`closeOnSend`).
  - `telegram profile` sets the bot's name, descriptions and command menu (core's commands, then every running portal's) from the assistant's settings, on the bot `SILAS_TELEGRAM_KEY` picks. Core does this by itself at start when they changed (#203); the command sets them now, for a new bot token say.
  - `install` puts the staged build it runs from in the app's folder: it backs the database up (kind `install`, without migrating), asks the shell to quit, swaps the folders, starts the app and waits for it to be healthy, and swaps back when it isn't. A build that differs only in `core\` (proven by `shell.json` and the other files' bytes) swaps `core\` alone while the shell keeps running: it holds core with `<home>\core.hold`, asks the shell to restart core, swaps, and lets go (#198). `install --rollback` puts the previous install back. The stage's `install.cmd` runs it, and it is the owner's command on the real machine ([docs/install.md](../../docs/install.md); `src/ops/install.ts` has the steps, `src/ops/install-run.ts` the real shell and health). For it, `/v1/health` also names the Telegram poller's state (`telegram`, such as `off` or `polling`).
- **`pnpm bundle:core [outDir]`** builds `apps/core/dist/` (rolldown). A plain `node.exe` runs it with nothing else installed:
  - `core.mjs` and `cli.mjs`, one ESM file each;
  - `claude-statusline.mjs` (`src/tools/claude-statusline.ts`), Claude Code's statusline and the desktop app task's writer for `<home>\claude-limits.json`, which the usage plugin reads. It imports only Node, so it starts fast (`plugins/usage/README.md`);
  - `assets/`, the migration folders and the built UI (`assets/apps/ui/dist/`, which core serves to the shell's windows; the bundle builds it first). Code finds files with `new URL('<relative>', import.meta.url)`, and the bundler points each such URL at a copy here;
  - `node_modules/`, with only the keyring and this platform's native binary;
  - `licences.json`, every third-party package in the bundle with its declared licence, the UI's included;
  - `build.json`, the build stamp: `{ "id", "commit", "commitTime", "dirty", "builtAt" }`. `id` is the commit's first 10 characters (a fixed length, so one commit has one id in every clone), with `-dirty` after them when `git status --porcelain` wasn't empty, or `unknown` when git couldn't be read (the build still works). Git is read at build time only. Core reads the file beside its own code at start (`src/version.ts`) and shows it in `/v1/health`, `cli doctor` and the hub's top bar; with no file, a run from source, the build is `dev`. A staged folder has it at `core\build.json`, and so does the installed one, so either can be read without starting it. Core also keeps the build a home last started on (`src/build-start.ts`, the `settings` row `core`/`build`): `RunningCore.build` is `{ id, firstStartOnThisBuild, previousBuild }`, and a `dev` run never counts as a new build.

  **Licence check (ADR-0009):** the build fails, and leaves no bundle, if any package whose code lands in `core.mjs`, `cli.mjs`, the UI or the copied `node_modules/` isn't permissively licensed (MIT, ISC, BSD, Apache-2.0 and a few more; see `scripts/lib/licences.ts`). GPL, AGPL, LGPL, SSPL, MPL, `UNLICENSED`, a custom or missing licence all fail. A reviewed exception goes in `scripts/licences-allowed.json` with its exact `name@version`, the licence it declares and a reason; it lapses when either changes. This is why `ffmpeg-for-homebridge` (GPL ffmpeg builds, and no licence field) is replaced by a stub in `pnpm-workspace.yaml`.

  `scripts/bundle-core.test.ts` builds it outside the repo, runs it and runs its `doctor` on every `pnpm check`, so CI runs the licence check too.

## Layout

| Path                                   | What                                                                                                                                    |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `src/main.ts`                          | Process entry: config, start, signals, stdin lifeline                                                                                   |
| `src/cli.ts`, `src/ops/`               | The command line: `doctor`, `secrets ...`, `layout ...`                                                                                 |
| `src/core.ts`                          | `startCore()`: dirs, logger, HTTP server, `core.json`; used by tests too                                                                |
| `src/config.ts`                        | Environment parsing (zod)                                                                                                               |
| `src/paths.ts`                         | Every location, derived from the data home                                                                                              |
| `src/log.ts`                           | pino logger with redaction, startup log rotation                                                                                        |
| `src/core-file.ts`                     | Atomic `core.json` write, read and remove                                                                                               |
| `src/home-lock.ts`                     | One core per data home: the lock on `core.lock`, held by the running core                                                               |
| `src/http/app.ts`                      | The Hono app and its routes                                                                                                             |
| `src/http/ui.ts`                       | The built UI for the shell's windows, signed for the shell                                                                              |
| `src/http/middleware/host-origin.ts`   | Only our own Host and Origins get through                                                                                               |
| `src/http/middleware/auth.ts`          | Bearer tokens (header, or subprotocol for WebSockets) and scopes                                                                        |
| `src/http/routes/`                     | `/v1/auth`, `/v1/plugins`, `/v1/actions`, `/v1/events`, `/v1/jobs`, `/v1/ai`, `/v1/profile`, `/v1/layout`                               |
| `src/profile/`                         | The owner profile store                                                                                                                 |
| `src/layout/`                          | Widget places and locks                                                                                                                 |
| `src/assistant/`                       | The assistant: settings, prompt and its actions (ADR-0011)                                                                              |
| `src/telegram/`                        | Telegram: the client and its fake, the poller, commands, formatting (ADR-0011)                                                          |
| `src/alerts/`                          | Alerts: raising and holding back by key, button presses, switches and options (ADR-0015); quiet hours, the ceiling and the retry (#209) |
| `src/ai/service.ts`                    | Claude for plugins: checks, reserves, calls, records                                                                                    |
| `src/ai/budget.ts`                     | The caps, enforced by reserving each call's worst-case cost                                                                             |
| `src/ai/ledger.ts`, `legacy-import.ts` | Where spend is recorded: `ai_usage`, and the one-time import of v0.1's jsonl files                                                      |
| `src/ai/pricing.ts`                    | Per-token prices and the worst case                                                                                                     |
| `src/ai/client.ts`, `fake-client.ts`   | The Anthropic API (key from the secret store) and a fake for tests/dev                                                                  |
| `src/time.ts`, `src/semaphore.ts`      | Calendar days in a time zone; a small async semaphore                                                                                   |
| `src/plugins/registry.ts`              | Checks and indexes the compiled-in plugins                                                                                              |
| `src/plugins/switches.ts`              | Which portals are on in a home, and the watch that restarts core when that changes                                                      |
| `src/plugins/host.ts`                  | Runs actions (validation, time limits, errors) and plugin contexts                                                                      |
| `src/plugins/tools.ts`                 | JSON Schemas and strict Claude tools from action contracts                                                                              |
| `src/plugins/plugins.gen.ts`           | Generated plugin list (`pnpm gen:plugins`)                                                                                              |
| `src/events/bus.ts`                    | In-process events, with the last value kept per retained topic                                                                          |
| `src/jobs/scheduler.ts`                | Cron jobs: no overlap, one catch-up run after missed times                                                                              |
| `src/jobs/core-jobs.ts`                | Core's own jobs (the nightly backup)                                                                                                    |
| `src/auth/`, `src/secrets/`            | Token registry and scopes; encrypted secret store                                                                                       |
| `src/db/client.ts`                     | Opens SQLite (`node:sqlite`, WAL) with Drizzle on top                                                                                   |
| `src/db/migrate.ts`                    | Applies migrations per owner, refuses newer or edited ones                                                                              |
| `src/db/backup.ts`                     | Online backups and retention                                                                                                            |
| `src/db/schema/core.ts`                | Core's own tables                                                                                                                       |
| `migrations/core/`                     | Generated SQL migrations (never edit a merged one)                                                                                      |
| `test/`                                | Vitest: unit tests, `app.request()` tests, and real-process tests                                                                       |

## Database

- One SQLite file, `<home>\silas-portals.db`, in WAL mode. It is the source of truth (ADR-0003).
- **Changing the schema:**
  1. Edit `src/db/schema/core.ts`.
  2. Run `pnpm --filter @silas/core db:generate --name <what-changed>`.
  3. Commit the new folder under `migrations/core/`.
- **Applying migrations:** at startup, core applies pending migrations, each in its own transaction, and records it with a checksum in `_migrations`.
- **What core refuses:** a database that has migrations this version doesn't know (it was written by a newer app), and a merged migration that was edited afterwards.
- **Backups:**
  - core backs up an existing database before migrating it;
  - the `core.backup` job runs `runScheduledBackup()` nightly at 03:30 (or once at the next start, if the PC was off), keeping 7 daily, 4 weekly and 5 pre-migration copies in `<home>\backups\`; manual backups are never pruned.
- **Plugin tables** are named `<id>_...`, and their migrations sit in the plugin (`definePlugin({ migrations: new URL('../migrations/', import.meta.url) })`). They are applied after core's.
