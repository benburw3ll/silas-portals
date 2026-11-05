# @widgetbutler/core

The headless TypeScript service that owns all of WidgetButler's behaviour and data. The design is in [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md), and the decisions behind it in [docs/adr/](../../docs/adr/README.md).

## Run it in development

From the repo root, in PowerShell:

```powershell
$env:WIDGETBUTLER_HOME = "$PWD\.dev-home"   # never your real data home
$env:WIDGETBUTLER_KEY_PROVIDER = 'file'     # dev master key in .dev-home, not Credential Manager
$env:WIDGETBUTLER_BOOTSTRAP_TOKEN = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$env:WIDGETBUTLER_DEV_PLUGINS = '1'         # also load plugins/example
$env:WIDGETBUTLER_AI_CLIENT = 'fake'        # answer AI calls locally, never spending money
pnpm --filter @widgetbutler/core dev        # node --watch src/main.ts
pnpm --filter @widgetbutler/core cli doctor # in another terminal with the same variables
```

Core binds a free port on `127.0.0.1` and writes it to `<home>\core.json`. Only `/v1/health` is open; everything else needs a bearer token, such as the bootstrap token above:

```powershell
$port = (Get-Content .dev-home\core.json | ConvertFrom-Json).port
$auth = @{ Authorization = "Bearer $env:WIDGETBUTLER_BOOTSTRAP_TOKEN" }
irm "http://127.0.0.1:$port/v1/health"
irm "http://127.0.0.1:$port/v1/auth/whoami" -Headers $auth
irm "http://127.0.0.1:$port/v1/actions/example.echo" -Method Post -Headers $auth -ContentType 'application/json' -Body '{"text":"hi","times":2}'
irm "http://127.0.0.1:$port/v1/actions/example.ask" -Method Post -Headers $auth -ContentType 'application/json' -Body '{"question":"Hi?"}'
irm "http://127.0.0.1:$port/v1/ai/usage" -Headers $auth
```

## API

| Route                              | Who                          | What                                                                                                                                 |
| ---------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /v1/health`                   | anyone                       | Version and API version; the shell polls it while core starts.                                                                       |
| `GET /v1/auth/whoami`              | any token                    | The token's name and scopes.                                                                                                         |
| `/v1/auth/tokens`                  | admin                        | List, create (`POST`) and revoke (`DELETE /:id`) tokens.                                                                             |
| `GET /v1/plugins`                  | any token                    | The loaded plugins its scopes cover, with `widget: true` for those with a widget window, and `experimental` where a plugin has one.  |
| `GET /v1/actions`                  | any token                    | The actions its scopes cover, with input and output JSON Schemas.                                                                    |
| `POST /v1/actions/<name>`          | `plugin:<id>`                | Runs an action: `{ "output": ... }`, or `{ "error", "message"?, "issues"? }` with a 4xx/5xx.                                         |
| `GET /v1/events` (WebSocket)       | `plugin:<id>` for its topics | Live events; see the protocol at the top of `src/http/routes/events.ts`.                                                             |
| `GET /v1/jobs`                     | admin                        | Scheduled jobs with their last and next runs.                                                                                        |
| `POST /v1/jobs/<name>/run`         | admin                        | Runs a job now (202), unless it is already running (409).                                                                            |
| `GET /v1/ai/usage`                 | admin                        | AI spend today, this month and in total, the caps, and the cost held by calls in progress.                                           |
| `GET /v1/profile`                  | any token                    | The owner's name, time zone and units; admins also get the "about me" text, the export folders and `exportFoldersInUse`.             |
| `PATCH /v1/profile`                | admin                        | Changes any profile fields (units one at a time); unknown fields get a 400.                                                          |
| `GET /v1/layout`                   | admin                        | Each widget's lock and saved places (the shell's; see "Widget layout").                                                              |
| `PUT /v1/layout/<widget>/position` | admin                        | Saves a widget's place for one setup: `{ setup, monitor, x, y }`.                                                                    |
| `PUT /v1/layout/<widget>/lock`     | admin                        | Saves a widget's lock: `{ locked }`.                                                                                                 |
| `GET /v1/assistant`                | admin                        | The assistant's settings, built-in rules, tools by area, and the exact system prompt and tools.                                      |
| `PATCH /v1/assistant`              | admin                        | Changes its settings (strict): limits and model field by field; rules, tools and areas whole.                                        |
| `GET /v1/telegram`                 | admin                        | Whether core runs the Telegram bot, which bot, whether it is polling (and why not) and the last update. Never the token or the chat. |
| `GET /v1/alerts`                   | admin                        | Every alert: its switch, options and their JSON Schema, its plugin's mode, how many are active, and whether Telegram can send.       |
| `PATCH /v1/alerts/<name>`          | admin                        | Switches an alert (`{ on }`) or changes some of its options (`{ options }`); it applies at once.                                     |

Browsers can't set headers on a WebSocket, so `/v1/events` takes the token as a second subprotocol: `new WebSocket(url, ['widgetbutler.v1', 'bearer.' + token])`. Core answers with `widgetbutler.v1` only.

## Plugins

- A plugin lives in `plugins/<id>/`: `manifest.ts`, `contract.ts` (its actions and events as zod schemas, with no server code, so widget UIs import them too) and `server/index.ts` (a `definePlugin()` default export). [plugins/example](../../plugins/example/) shows every part; it is dev-only and loads with `WIDGETBUTLER_DEV_PLUGINS=1`.
- Plugins are compiled in (ADR-0006). After adding or removing one, run `pnpm gen:plugins` to rewrite `src/plugins/plugins.gen.ts`; `pnpm check` fails while it is stale.
- At startup the registry refuses a plugin with a duplicate or reserved id (`core`, `legacy`, `assistant`, `telegram`, `anthropic`), a name outside its `<id>.` prefix, an input that isn't a `z.object()`, a schema JSON Schema can't express, a Telegram command that is core's own or another plugin's, or a callback port that is v0.1's (8765, 8766), outside 1024–65535 or another plugin's.
- **Telegram commands** (ADR-0014): `commands: [defineCommand({ command, description, run, claim? })]`. See "Telegram" below.
- **Alerts** (ADR-0015): `alerts: [defineAlert({ name, title, description, options?, onButton })]`, raised with `ctx.alerts`. See "Alerts" below.
- **Actions:** the input is checked before the handler runs and the result after it; each call has a time limit (30 s by default). Throw `ActionError(code, message, status)` for expected failures; its code and message reach the caller. Anything else becomes a generic 500 and a log line.
- **Claude tools:** `toClaudeTool()` turns an action into a strict tool named `<id>_<name>`. Limits strict tools can't express (lengths, ranges, defaults, patterns) are written into the field's description.
- **Chat photos:** an action whose output has a top-level `chatPhoto` (the SDK's `ChatPhoto`: `{ type: 'image/jpeg' | 'image/png', data: base64, caption? }`) gets the photo sent to the chat the assistant is answering. See "The assistant" below.
- **Experimental:** a manifest's `experimental` is one sentence on why the plugin can break without notice (Ring's unofficial API, ADR-0017). `check-plugins` wants one line ending in a full stop, at most 300 characters. `GET /v1/plugins`, `cli plugins list`, `cli doctor` and the hub's Widgets and Assistant pages show it as "experimental: <sentence>".
- **Events:** `ctx.emit(event, payload)` checks the payload and publishes it. A plugin can only emit its own registered events. Retained events (the default) are replayed to late subscribers.
- **Jobs:** cron schedules in the owner's time zone, so a change to it moves them at once. Runs never overlap, and missed runs (sleep, shutdown) are caught up once unless the job sets `catchUp: false`. A sixth field gives seconds; a job that runs that often sets `quiet: true`, so its successful runs log at debug. Core's own jobs are `core.backup` (03:30) and, with a legacy root, `core.legacyActions` (every 5 minutes).
- **Owner:** `ctx.owner()` gives the owner's name, time zone and units as they are now; `ctx.dayOf(at?)` gives the owner's calendar day (`YYYY-MM-DD`), the key for daily records. Store times in UTC alongside it.
- **AI:** `ctx.ai.ask({ model, system, messages, maxTokens, effort, cache, aboutOwner })` for text, and `ctx.ai.askJson(schema, request)` for JSON checked against a zod schema (structured outputs). See "AI" below.
- **Tables** (ADR-0012): `ctx.db` is Drizzle on core's database. A plugin defines its tables in `server/schema.ts`, named `<id>_...`, and generates migrations into `migrations/` with its own `drizzle.config.ts` (`plugins/example` has one). `check-plugins` refuses a table or index without the prefix. Server tests use `testDb(plugin.migrations)` from `@widgetbutler/sdk/testing/db`.
- **Exports** (ADR-0012, ADR-0013): there are none unless the owner sets export folders; the database is the only copy. `ctx.exports.write(path, data)` writes `<folder>\<plugin name>\<path>` in every export folder of the profile: atomically, with a `.bak` of the previous copy, and not at all when the bytes are the same. It answers one result per folder (`written`, `unchanged` or `failed` with a code such as `missing`), and refuses in shadow mode. `ctx.exports.read(path)` reads from the first folder in either mode. Shadow imports read v0.1's own files from `ctx.legacyDocuments` instead: v0.1's Documents folder, while a legacy root is set. Logs name folders by index, never by path. Server tests get an in-memory folder: `fakeContext({ files })`.
- **Secrets** (ADR-0016): `ctx.secrets.get|has|set|delete|rotate(name)` reach only the plugin's own secrets. A plugin names one without its prefix (`tokens`), and core stores it as `<id>.tokens`. In shadow mode it can read them, but changing one is refused (409 `read_only`), so a rotating token has one owner until the cutover. Values never belong in results or logs. Tests: `fakeContext({ secrets })`, a map by short name.
- **Blobs** (ADR-0016): `ctx.blobs.put(bytes)` keeps a JPEG, PNG, GIF or WebP image or an MP4 video (told from its bytes: an ISO-BMFF `ftyp` box at byte 4 is MP4, unless its brand is a HEIF or AVIF image; at most 25 MB) in `<home>\blobs\<id>\`, named by its SHA-256, so storing it again is a no-op. A caller that takes only some types says so: `put(bytes, { types: IMAGE_BLOB_TYPES })` refuses anything else (Physique does, so an upload is still a photo). `get(id)` and `delete(id)` reach only the plugin's own. Allowed in shadow mode. Widgets get files through the plugin's actions. The nightly backup covers the database, not `blobs\`; `cli doctor` reports what's there. Tests: `fakeContext({ blobs })`.
- **Sign-in callbacks** (ADR-0016): `ctx.loopback.receive({ port, path, url: (state) => …, handle })` waits for one OAuth callback on a port the manifest lists in `callbackPorts`. Core listens on `127.0.0.1` and `::1` only while it waits (at most 10 minutes), makes and checks the `state`, opens the https sign-in page in the default browser, passes the first matching callback's query to `handle`, shows its `{ ok, message }` on the page, and closes the port. Refused in shadow mode. Tests: `fakeContext({ loopback: (url) => ({ code: '…' }) })` plays the provider.
- **Modes** (ADR-0012): a plugin whose manifest `replaces` a v0.1 widget starts in `shadow`. There, core refuses its `mutates` actions (409 `read_only`) and its AI calls, and schedules only jobs without a `mode` or with `mode: 'shadow'`. `cli plugins mode <id> write` cuts it over: its writes, AI calls and `mode: 'write'` jobs work, the bridge stops offering the v0.1 actions it `replaces`, and the assistant answers that widget's area from core. Core reads modes at start, so restart the shell after a change. `ctx.mode()` tells plugin code which mode it is in.

## v0.1 actions (the forward bridge)

- With `WIDGETBUTLER_LEGACY_ROOT` set, core offers each action of the running v0.1 hub as `legacy.<name>`, such as `legacy.hue_set` (ADR-0002). They are listed and called like any action, with the scope `plugin:legacy` (admins only for now), and work as Claude tools.
- **How:** core reads the hub's `GET /api/actions` at start and every 5 minutes, and forwards calls to `POST /api/actions/<name>` with the hub's existing `cli` token from `secrets\hub-tokens.json`. v0.1 isn't changed.
- **Checks:** input is checked against the hub's own JSON Schema before it is forwarded. Every legacy action is treated as one that changes things, and has a 2-minute limit.
- **Errors:**
  - v0.1's `{ ok: false, error }` answers become a 422 `legacy_error` with v0.1's message;
  - a hub that is down, refuses the token, or whose token can't be read gives a 503 `legacy_unavailable`;
  - if the hub is down, core keeps the last list.
- **Not bridged:** `bot_rules`, which v0.1 keeps to its own admin callers.
- **Porting a plugin** replaces its `legacy.*` actions with native ones, under an alias if callers already use the old names.

## The assistant

The assistant is part of core, not a plugin (ADR-0011): it reaches every area through actions, as Claude tools. M3 brings it over from v0.1's hub step by step; the Telegram cutover comes last.

- **Settings** (`src/assistant/settings.ts`, ported from v0.1's `hub/rules.mjs`):
  - the owner's rules: at most 50, each one line of at most 300 characters, each with an id, a switch, a source (`default`, `hub` or `chat`) and the day it was added;
  - tools switched off, by action name;
  - which side answers for an area both systems have (`legacy` until its plugin's cutover, then `core`);
  - limits: `asksPerDay` (1–500, default 50) and `memoryTurns` (0–20, default 6);
  - the model: Sonnet 5.5 at effort `low` with 4,096 max tokens, as in v0.1;
  - `aboutMe`: whether the profile's "about me" text goes with every message (off by default).

  Stored settings are read leniently, cleaned the way v0.1 does it, and `PATCH /v1/assistant` is strict.

- **The prompt** (`src/assistant/prompt.ts`) is v0.1's `buildSystem()`. Tools are listed by area: v0.1's areas come from its `GET /api/bot`, which the bridge reads with its actions, and native plugins from their manifests.
  - Differences from v0.1, pinned by a test against v0.1's own code: tool names are action names (`legacy_hue_set`, `assistant_rules`); "succeeded" replaces "returned ok:true"; and one line gives the profile's time zone and units.
- **`assistant.rules`** is v0.1's `bot_rules` tool: list, add (a repeat switches the rule back on) and switch rules. The assistant's actions use the scope `plugin:assistant`, which only admins hold.
- **From v0.1:** on the first start with a legacy root, while nothing is saved, core imports `datahubot.json`:
  - rules (v0.1's `panel` source becomes `hub`, and `telegram` becomes `chat`);
  - tools switched off (`hue_mood` becomes `legacy.hue_mood`, and `bot_rules` becomes `assistant.rules`);
  - limits.

  v0.1's alerts stay in v0.1. `cli assistant import-legacy --overwrite` takes the final copy at the Telegram cutover.

- **The tool loop** (`src/assistant/loop.ts`) is v0.1's `hAsk()`:
  - The prompt and tools are built once per message, and each message starts with the owner's date and time.
  - Up to 6 rounds may call tools; a 7th, if Claude still wants them, has `tool_choice: none`.
  - Claude's turns go back unchanged, thinking blocks and all, so the conversation is append-only within a message.
  - Parallel calls run together through the plugin host, and their results go back in one message, cut at 8,000 characters. A failed, switched-off or unknown tool gets an error result.
  - **Chat photos:** a result with a top-level `chatPhoto` (`ChatPhoto`, at most 10 MB) has the photo sent to the Telegram chat being answered, with its plain-text `caption` if it has one, before the answer. Claude never gets the bytes: the field becomes `"sent to the chat"`, or why not (`"not sent: no chat"` for the hub's "Try it", `"not sent: Telegram refused it"`, `"not sent: over 10 MB"`, `"not sent: not a JPEG or PNG photo"`). HTTP callers and widgets get the photo as plain data.
  - **What the owner gets back:**
    - a refusal gets v0.1's "I can't help with that one (…)";
    - a reached cap answers "⛔" with the cap's message;
    - a reply cut off at the token limit is marked as cut short.
  - Each round is one `AiService.converse()` call charged to `core:assistant`, under the per-caller cap.
- **Chat memory** (`assistant_messages`) keeps the last `memoryTurns` questions and answers of each chat, as text only, so it survives restarts. Tool calls and thinking are never kept. `/reset` clears a chat.
- **The daily limit** counts answered questions on the owner's day, across every channel.
- **The hub's "Try it" box** is `assistant.ask { text }` and `assistant.reset`, one chat on the `hub` channel. Neither is a tool.
- **Logs** record tool names, ok or error, lengths, rounds, cost and durations (and a chat photo's outcome and size), never message, answer or tool text, or a photo.

## Telegram

Core's Telegram bot (ADR-0011), off until `cli telegram enable`. Only one `getUpdates` poller can run per bot token, and v0.1's hub polls the real bot until the Telegram cutover, so core never polls it before then.

- **Which bot:** `WIDGETBUTLER_TELEGRAM_KEY=live` uses `telegram.bot-token`, the real bot. `dev` uses `telegram.dev-bot-token`, a separate bot from @BotFather (v0.1's `secrets\telegram-dev.json`), which dev core can poll without touching the real one.
- **Never in dev or tests:** `WIDGETBUTLER_TELEGRAM_CLIENT=fake` answers locally and reaches nothing. `pnpm dev` sets it, and tests always use the fake.
- **The live token** is copied only by `cli secrets import-legacy --with-telegram`, at the cutover.
- **The poller:**
  - It long-polls messages and button presses, and saves the offset after each batch, so a restart neither loses nor repeats an update.
  - It handles updates one at a time in arrival order, off the polling loop.
  - It answers one chat, captured from the first private `/start` while none is set, and ignores all others.
- **What core answers:** plain text and `/ask` (the assistant, channel `telegram`, with the chat's own memory), `/reset`, `/rules`, `/start` and `/help`, and buttons whose data starts with `wb:`.
- **Plugins' commands** (ADR-0014), in `telegram/commands.ts`:
  - A plugin's `/<command>` runs its `run` with the plugin's context, under its time limit, before anything goes to v0.1.
  - Before a plain message reaches the assistant, each plugin's `claim` may take the whole message (exact matches only, 2 seconds at most). Claimed messages cost no AI and don't count toward the daily question limit.
  - Replies are light Markdown, made into HTML by core. Buttons carry a command, sent as `wb:<command>` within Telegram's 64 bytes.
  - A reply with a `photo` (`{ mediaType: 'image/jpeg' | 'image/png', data }`, at most 10 MB) is sent as one photo, with the text as its caption and the buttons under it. A text over Telegram's 1,024-character caption follows the photo as its own message, with the buttons.
  - `/help` lists them under "Widgets".
  - A plugin in shadow mode answers none; v0.1 keeps its commands until the cutover.
- **Everything else goes to v0.1** (with a legacy root):
  - Core answers a button press, then hands the update to v0.1's `POST /api/telegram/update` through the bridge, with v0.1's `cli` token. v0.1 runs it through its own handlers and replies with its own messages.
  - `/help` lists v0.1's commands and buttons while they live there.
  - If the hub isn't answering, the owner is told so.
  - A plugin's port claims its command in core. Then v0.1's buttons for it, in `/help` and under v0.1's old messages, run core's command: `cmd:/meal` runs `/meal`, and Ring's `ring:snap`, `ring:snapf` and `ring:events` run `/ring snap`, `/ring snap new` and `/ring events`. In shadow mode, or after a rollback, they stay v0.1's.
- **Formatting, as v0.1 does it:** the assistant's Markdown becomes Telegram HTML; long answers are split under Telegram's limit, with the buttons on the last part; and a message whose HTML Telegram refuses is sent again as plain text.
- **Safety:**
  - **The interlock:** with the live bot and a legacy root, core polls only once v0.1 says its poller is off. That is its `/api/health` `telegramPoller: false`, or, while its hub is down, `"poller": false` in its `data\hub\config.json`. Core checks at `cli telegram enable` and at every start; until then it stays `blocked`.
  - A 409 conflict means another poller holds the token. Core backs off for 5, 10, 20 and 40 seconds, then stops in state `conflict`.
- **Logs** record command names, lengths and durations, never message text, the chat's id or the token, which is masked everywhere.

## Alerts

Messages core pushes to the owner over its Telegram bot when something needs attention, with buttons that come back to the plugin (ADR-0015). `plugins/example` has one (`example.reminder`, raised by `example.nudge`).

- **Declaring:** `defineAlert({ name, title, description, options?, defaultOn?, cooldownMs?, buttonTimeoutMs?, onButton })` in `definePlugin({ alerts })`. `options` is a zod object of numbers and switches, each with a default and a `.describe()` (the hub shows it as the field's label).
- **Raising:** `await ctx.alerts.raise(alert, key, { text, buttons?, photo? })`. The key is an id (a room's, an event's), never text. The text is light Markdown; buttons are `{ text, id }`, sent as `wa:<row>:<id>`; a JPEG or PNG photo carries the text as its caption. It answers `sent`, or why not:
  - `open`: the last one for this key has had no press or resolve yet;
  - `snoozed` or `muted`: a press held this key back for a while, or until it's resolved;
  - `cooldown`: within the alert's `cooldownMs` of the last message for this key;
  - `off`: the owner switched it off;
  - `shadow`: the plugin isn't cut over, so v0.1 still alerts;
  - `no-telegram`: core's bot is off or has no chat;
  - `failed`: Telegram refused it. Nothing is recorded, so the next raise tries again.
- **Resolving:** `await ctx.alerts.resolve(alert, key, { text? })` ends it, so the next raise sends afresh. With a text, that's sent too, if an alert was open or held back.
- **Options:** `await ctx.alerts.options(alert)` gives the owner's values, defaults filled in.
- **Buttons:** a press runs `onButton({ key, button }, ctx)` with the plugin's context, under `buttonTimeoutMs` (30 s). Its answer `{ text, snoozeMinutes?, mute?, resolve? }` replaces the message (or the photo's caption), and holds the key back or ends it. An `ActionError` or a failure is sent as its own message, so the buttons stay. A press on a row pruned after 30 days answers "That alert has expired."
- **State:** the `alerts` table keeps one row per name and key (open, answered with its hold, or resolved), so a restart neither repeats an alert nor forgets a snooze.
- **Settings:** each alert's switch and options are `settings` rows (owner `alerts`), read on every use: `GET`/`PATCH /v1/alerts`, `cli alerts list|on|off|set`, and the Alerts card on the hub's Assistant page.
- **Tests:** `fakeContext({ alertsOff, alertOptions })` keeps one alert open per key and records `raised` and `resolved`; call `alert.onButton` directly for presses.
- **Logs** carry the alert's name, the status and timings, never the text or the key.

## Owner profile

- Name, time zone, units (weight, length, temperature), an "about me" text for the AI, and the export folders (ADR-0012), stored in `settings` (ADR-0007). Nothing personal lives in code: `pnpm check` refuses Windows user folders, hard-coded time zones outside tests, and the owner's name (read from `profile.local.json` in the checkout, when there is one).
- **Until it is saved,** neutral defaults apply and the time zone follows the machine's.
- **The time zone** sets the owner's days everywhere: `ctx.dayOf()`, the daily and monthly AI caps, and job schedules.
- **"About me"** goes only to admins and to AI requests that set `aboutOwner: true`; plugins never see it.
- **Export folders:** optional, at most four absolute folders, edited on the hub's Settings page; plugins also write readable copies into each one. Until they're set (`null`) there are none: the database is the only copy (ADR-0013). They name the owner's folders, so only admins see them, and logs never do.
- **First setup:** write `profile.local.json` in the v0.1 checkout (it is gitignored), with any of the fields:

  ```json
  { "name": "…", "timeZone": "Area/City", "units": { "weight": "kg" }, "aboutMe": "…" }
  ```

  The first time core starts with `WIDGETBUTLER_LEGACY_ROOT` set and no saved profile, it imports the file. After that the database is the source of truth: change it with `PATCH /v1/profile`.

## Widget layout

- **What's kept:** where each widget window sits and whether it's locked, in `layout_positions` and `layout_locks`. Only the shell reads and writes them (admin token); widgets ask the shell, which checks and saves (`apps/desktop`).
- **Geometry is the shell's:** core keeps what it's given and doesn't know about monitors.
  - A place is per setup (the set of monitors connected): logical pixels from the top-left of one monitor's work area.
  - Setup and monitor keys are the shell's hashes.
  - The shell decides which place applies (`apps/desktop/src-tauri/src/layout.rs`).
- **Locks:** a widget is locked until it's unlocked, as in v0.1.
- **v0.1:** `cli layout import-legacy <widget>...` brings widgets' places and locks over from v0.1's `data\layout.json`, at each widget's cutover (docs/migration/cutover-template.md). Restart the shell afterwards. The meal widget kept its place in its tracker instead (`data\meal-tracker.json`, `left` and `top`), which is read when `layout.json` has none.
  - Places are kept as v0.1 had them (WPF Left/Top), under the setup `legacy`.
  - A place that hasn't changed in v0.1 is left alone, so a second run changes nothing, and a widget dragged since keeps its newer place.
  - A lock is brought over only if none is saved.

## AI

- **Models:** Claude Opus 5.5 (the default), Sonnet 5.5 and Haiku 5.5, priced per token in `src/ai/pricing.ts`. Messages take text, images and PDFs (`{ type: 'document', mediaType: 'application/pdf', data }`, base64, at most 10 MB), which Claude reads whole, text and pages.
- **Caps** (ADR-0008): $1 a day, $5 a month and $5 in total, and $0.50 a day per plugin. Never raise a cap without the owner's explicit OK.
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
- **Keys:** the secret `anthropic.api-key`, or `anthropic.dev-api-key` with `WIDGETBUTLER_AI_KEY=dev`. `WIDGETBUTLER_AI_CLIENT=fake` needs neither. Logs record ids, token counts, costs and durations, never prompts or replies.

## Environment

| Variable                       | Default                       | Meaning                                                                                                                                                                               |
| ------------------------------ | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WIDGETBUTLER_HOME`            | `%LOCALAPPDATA%\WidgetButler` | Data home: database, logs, blobs, backups, `core.json`. Must be absolute.                                                                                                             |
| `WIDGETBUTLER_PORT`            | `0` (any free port)           | Port on `127.0.0.1`.                                                                                                                                                                  |
| `WIDGETBUTLER_LOG_LEVEL`       | `info`                        | `fatal`, `error`, `warn`, `info`, `debug` or `trace`. Logs go to `<home>\logs\core.log` and stdout.                                                                                   |
| `WIDGETBUTLER_LIFELINE`        | `none`                        | `stdin`: exit when stdin closes. The shell sets it, so core dies with the shell.                                                                                                      |
| `WIDGETBUTLER_DEV_ORIGINS`     | none                          | Extra allowed browser origins, comma-separated, loopback only (for example the Vite dev server).                                                                                      |
| `WIDGETBUTLER_LEGACY_ROOT`     | none                          | The v0.1 checkout. Without it, importers (including `profile.local.json`), the forward bridge and the shared AI ledger are off.                                                       |
| `WIDGETBUTLER_LEGACY_HUB`      | `http://127.0.0.1:8766`       | The v0.1 hub the forward bridge calls (loopback only; tests point it at a fake hub).                                                                                                  |
| `WIDGETBUTLER_KEY_PROVIDER`    | `keyring`                     | Where the master key lives: `keyring` (Windows Credential Manager, one entry per data home) or `file` (`<home>\dev-master.key`, dev and tests only).                                  |
| `WIDGETBUTLER_BOOTSTRAP_TOKEN` | none                          | An admin token, at least 32 characters, held in memory only. The shell generates one at each start. Core removes it from its environment once read, so nothing it spawns inherits it. |
| `WIDGETBUTLER_DEV_PLUGINS`     | `0`                           | `1` also loads dev-only plugins such as `plugins/example`.                                                                                                                            |
| `WIDGETBUTLER_AI_CLIENT`       | `anthropic`                   | `fake` answers AI calls locally without spending anything (dev runs).                                                                                                                 |
| `WIDGETBUTLER_AI_KEY`          | `live`                        | `dev` uses the stored dev key (`anthropic.dev-api-key`), which has its own spend limit in the Claude Console.                                                                         |
| `WIDGETBUTLER_TELEGRAM_CLIENT` | `telegram`                    | `fake` answers Telegram calls locally, so nothing reaches Telegram (dev runs; tests always use it).                                                                                   |
| `WIDGETBUTLER_TELEGRAM_KEY`    | `live`                        | `dev` uses the dev bot's token (`telegram.dev-bot-token`), never the real bot.                                                                                                        |

**`<home>\config.json`:** a shell started from Explorer or at login has none of these variables. So a data home can keep three of them itself, which `cli` uses too:

```json
{
  "legacyRoot": "C:\\path\\to\\the\\v0.1\\checkout",
  "legacyHub": "http://127.0.0.1:8766",
  "logLevel": "info"
}
```

- Each key stands for `WIDGETBUTLER_LEGACY_ROOT`, `WIDGETBUTLER_LEGACY_HUB` or `WIDGETBUTLER_LOG_LEVEL`, and a variable that is set wins.
- Unknown keys and bad values stop core with an error that names the file.
- The file is optional.

## Secrets and tokens

- **Secrets** (ADR-0004):
  - each one is AES-256-GCM encrypted in the `secrets` table, with the master key in Credential Manager;
  - only core decrypts them, and every known value is masked in the logs;
  - `importLegacySecrets()` copies v0.1's Claude, Telegram, Hue and WHOOP client secrets, and never the rotating Ring or WHOOP tokens: those move only at their plugin's cutover (`importLegacyWhoopTokens()`, `importLegacyRingToken()`), and Ring's can go back for a rollback (`exportLegacyRingToken()`);
  - plugins reach their own through `ctx.secrets`, stored as `<plugin id>.<name>` (ADR-0016).
- **Tokens** (ADR-0005):
  - `wb_…` tokens, stored as SHA-256 hashes in `tokens`, with scopes (`admin`, `plugin:<id>`, `plugin:*`);
  - admin tokens manage them at `/v1/auth/tokens`, and `/v1/auth/whoami` says who a token is;
  - `POST /v1/auth/tokens` with `"ephemeral": true` makes a token that lives in memory only and ends with this core. The desktop shell makes one per window this way: `plugin:<id>` for a widget, admin for the hub.

## Command line and bundle

- **`cli`** reads the same `WIDGETBUTLER_*` variables as core, so it works on the same data home (`pnpm --filter @widgetbutler/core cli <command>` in dev, `node cli.mjs <command>` from a bundle):
  - `doctor` checks Node, the plugins (naming any experimental one, as a ✓), the data home, the database and its migrations, the master key, the secrets, the Claude key, the owner profile, AI spend, the running core and, with a legacy root, the v0.1 checkout and hub. Each line is ✓, ! (a warning, with what to do) or ✗. It exits 1 on any ✗. It only reads, so it is safe while core runs and never creates a home, database or key.
  - `secrets list` prints the names of stored secrets, never their values.
  - `secrets import-legacy [--overwrite] [--with-telegram] [--with-whoop-tokens] [--with-ring-token]` copies v0.1's Claude, Hue and WHOOP client secrets and the dev bot's token from the legacy root, for example the dev key (`secrets\anthropic-dev.key`). Only at their cutovers, and only when asked:
    - `--with-telegram`: the live bot's token;
    - `--with-whoop-tokens`: WHOOP's rotating tokens, refused (`running`, exit 1) unless v0.1's hub has the `whoop` widget stopped;
    - `--with-ring-token`: Ring's refresh token, refused unless v0.1's hub has both `ring` and `ringserver` stopped (its `data\hub-state.json`). It reads `secrets\ring-token.json` (`{ "refreshToken", "updatedAt" }`), stores `ring.token` as `{"refreshToken","updatedAt":"<now>"}` through `rotate()`, and renames v0.1's file `ring-token.json.migrated` (ADR-0017).
    - A rotating token is moved, not copied: v0.1's file is renamed `.migrated`, so only one side ever refreshes it. A token core already holds is kept unless `--overwrite`.
  - `secrets export-legacy --ring-token` is Ring's rollback, so v0.1's server starts without a new sign-in and 2FA code. It writes core's `ring.token` to v0.1's `secrets\ring-token.json` in v0.1's format (a temporary file, then a rename), never over a file v0.1 already has (a `.migrated` one is left alone), and only while Ring's saved mode is shadow. The steps:
    1. `cli plugins mode ring shadow`;
    2. restart the shell, so the running core no longer holds a Ring client;
    3. `cli secrets export-legacy --ring-token`;
    4. start v0.1's `ringserver` and `ring` widget through its hub.
  - Both print names and statuses only, never a value.
  - `plugins export <id> <folder>` writes a cut-over plugin's data into `<folder>\<name>\` in v0.1's formats, once (its `<id>.export` job), as the first step of a rollback (ADR-0013).
  - `plugins list` prints each plugin, the v0.1 widget it replaces, its mode and, under it, "experimental: <sentence>" if it has one. `plugins mode <id> shadow|write` cuts a plugin over from v0.1, or rolls it back, and sets the assistant's area to match (see "Plugins"); restart the shell afterwards.
  - `layout list` prints each widget's lock and saved places.
  - `layout import-legacy <widget>...` brings widgets' places and locks over from v0.1 (see "Widget layout").
  - `alerts list` prints each alert, on or off, its options and how many are active; `alerts on|off <name>` switches one, and `alerts set <name> <option>=<value>...` changes its options. Both apply to a running core at once.
  - `ai import-ledger <file>...` adds v0.1's AI cost logs to `ai_usage` (see "AI") and prints, for each file, what it added and skipped. Give absolute paths: `pnpm --filter` runs it in `apps/core`. Safe while core runs.
  - `telegram status`, `telegram enable` and `telegram disable` show and switch core's bot (see "Telegram"); restart the shell after a switch. `telegram import-legacy` copies v0.1's chat and update offset from its `data\hub\config.json`, at the cutover.
  - `assistant import-legacy [--overwrite]` copies v0.1's bot rules, tool switches and limits (see "The assistant"); restart the shell afterwards.
- **`pnpm bundle:core [outDir]`** builds `apps/core/dist/` (rolldown). A plain `node.exe` runs it with nothing else installed:
  - `core.mjs` and `cli.mjs`, one ESM file each;
  - `claude-statusline.mjs` (`src/tools/claude-statusline.ts`), Claude Code's statusline and the desktop app task's writer for `<home>\claude-limits.json`, which the usage plugin reads. It imports only Node, so it starts fast (`plugins/usage/README.md`);
  - `assets/`, the migration folders. Code finds files with `new URL('<relative>', import.meta.url)`, and the bundler points each such URL at a copy here;
  - `node_modules/`, with only the keyring and this platform's native binary;
  - `licences.json`, every third-party package in the bundle with its declared licence.

  **Licence check (ADR-0009):** the build fails, and leaves no bundle, if any package whose code lands in `core.mjs`, `cli.mjs` or the copied `node_modules/` isn't permissively licensed (MIT, ISC, BSD, Apache-2.0 and a few more; see `scripts/lib/licences.ts`). GPL, AGPL, LGPL, SSPL, MPL, `UNLICENSED`, a custom or missing licence all fail. A reviewed exception goes in `scripts/licences-allowed.json` with its exact `name@version`, the licence it declares and a reason; it lapses when either changes. This is why `ffmpeg-for-homebridge` (GPL ffmpeg builds, and no licence field) is replaced by a stub in `pnpm-workspace.yaml`.

  `scripts/bundle-core.test.ts` builds it outside the repo, runs it and runs its `doctor` on every `pnpm check`, so CI runs the licence check too.

## Layout

| Path                                   | What                                                                                                      |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `src/main.ts`                          | Process entry: config, start, signals, stdin lifeline                                                     |
| `src/cli.ts`, `src/ops/`               | The command line: `doctor`, `secrets ...`, `layout ...`                                                   |
| `src/core.ts`                          | `startCore()`: dirs, logger, HTTP server, `core.json`; used by tests too                                  |
| `src/config.ts`                        | Environment parsing (zod)                                                                                 |
| `src/paths.ts`                         | Every location, derived from the data home                                                                |
| `src/log.ts`                           | pino logger with redaction, startup log rotation                                                          |
| `src/core-file.ts`                     | Atomic `core.json` write, read and remove                                                                 |
| `src/http/app.ts`                      | The Hono app and its routes                                                                               |
| `src/http/middleware/host-origin.ts`   | Only our own Host and Origins get through                                                                 |
| `src/http/middleware/auth.ts`          | Bearer tokens (header, or subprotocol for WebSockets) and scopes                                          |
| `src/http/routes/`                     | `/v1/auth`, `/v1/plugins`, `/v1/actions`, `/v1/events`, `/v1/jobs`, `/v1/ai`, `/v1/profile`, `/v1/layout` |
| `src/profile/`                         | The owner profile store, and the one-time import of `profile.local.json`                                  |
| `src/layout/`                          | Widget places and locks, and the import from v0.1's `layout.json`                                         |
| `src/legacy/bridge.ts`                 | The forward bridge: v0.1's actions as `legacy.<name>`, and its tool groups                                |
| `src/assistant/`                       | The assistant: settings, prompt, v0.1 import and its actions (ADR-0011)                                   |
| `src/telegram/`                        | Telegram: the client and its fake, the poller, commands, formatting (ADR-0011)                            |
| `src/alerts/`                          | Alerts: raising and holding back by key, button presses, switches and options (ADR-0015)                  |
| `src/legacy/text.ts`                   | Helpers for reading v0.1's files (byte order marks, lenient JSON)                                         |
| `src/ai/service.ts`                    | Claude for plugins: checks, reserves, calls, records                                                      |
| `src/ai/budget.ts`                     | The caps, enforced by reserving each call's worst-case cost                                               |
| `src/ai/ledger.ts`, `legacy-import.ts` | Where spend is recorded: `ai_usage`, and the one-time import of v0.1's jsonl files                        |
| `src/ai/pricing.ts`                    | Per-token prices and the worst case                                                                       |
| `src/ai/client.ts`, `fake-client.ts`   | The Anthropic API (key from the secret store) and a fake for tests/dev                                    |
| `src/time.ts`, `src/semaphore.ts`      | Calendar days in a time zone; a small async semaphore                                                     |
| `src/plugins/registry.ts`              | Checks and indexes the compiled-in plugins                                                                |
| `src/plugins/modes.ts`                 | Each plugin's shadow or write mode (ADR-0012)                                                             |
| `src/plugins/host.ts`                  | Runs actions (validation, time limits, errors) and plugin contexts                                        |
| `src/plugins/tools.ts`                 | JSON Schemas and strict Claude tools from action contracts                                                |
| `src/plugins/plugins.gen.ts`           | Generated plugin list (`pnpm gen:plugins`)                                                                |
| `src/events/bus.ts`                    | In-process events, with the last value kept per retained topic                                            |
| `src/jobs/scheduler.ts`                | Cron jobs: no overlap, one catch-up run after missed times                                                |
| `src/jobs/core-jobs.ts`                | Core's own jobs (the nightly backup)                                                                      |
| `src/auth/`, `src/secrets/`            | Token registry and scopes; encrypted secret store                                                         |
| `src/db/client.ts`                     | Opens SQLite (`node:sqlite`, WAL) with Drizzle on top                                                     |
| `src/db/migrate.ts`                    | Applies migrations per owner, refuses newer or edited ones                                                |
| `src/db/backup.ts`                     | Online backups and retention                                                                              |
| `src/db/schema/core.ts`                | Core's own tables                                                                                         |
| `migrations/core/`                     | Generated SQL migrations (never edit a merged one)                                                        |
| `test/`                                | Vitest: unit tests, `app.request()` tests, and real-process tests                                         |

## Database

- One SQLite file, `<home>\widgetbutler.db`, in WAL mode. It is the source of truth (ADR-0003).
- **Changing the schema:**
  1. Edit `src/db/schema/core.ts`.
  2. Run `pnpm --filter @widgetbutler/core db:generate --name <what-changed>`.
  3. Commit the new folder under `migrations/core/`.
- **Applying migrations:** at startup, core applies pending migrations, each in its own transaction, and records it with a checksum in `_migrations`.
- **What core refuses:** a database that has migrations this version doesn't know (it was written by a newer app), and a merged migration that was edited afterwards.
- **Backups:**
  - core backs up an existing database before migrating it;
  - the `core.backup` job runs `runScheduledBackup()` nightly at 03:30 (or once at the next start, if the PC was off), keeping 7 daily, 4 weekly and 5 pre-migration copies in `<home>\backups\`; manual backups are never pruned.
- **Plugin tables** are named `<id>_...`, and their migrations sit in the plugin (`definePlugin({ migrations: new URL('../migrations/', import.meta.url) })`). They are applied after core's.
