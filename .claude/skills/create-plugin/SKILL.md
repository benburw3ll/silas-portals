---
name: create-plugin
description: How to build a Silas Portals portal (a plugin - plugins/<id>/ with a contract, server actions, events and jobs, a React widget and tests). Use whenever asked to add a widget, a plugin, a portal or a feature area - I want a widget where..., make a widget for that, a new portal that..., an app inside Silas for tracking something, let Silas do X through a new portal - or to add an action, event, job, table or nudge to an existing portal, even if they don't name the skill. Not for only planning or filing a portal's stories (scribe), a body or console look pass with no server change (silas-console-designer) or Silas's own chat behaviour in core.
---

# Create a plugin

A plugin is one folder, `plugins/<id>/`, holding everything for one area: its contract, its server code (actions, events, jobs), its widget and its tests. Core compiles plugins in, so there is no runtime loading. The pieces are explained in `apps/core/README.md` ("Plugins", "AI", "Owner profile"), `packages/sdk/README.md` and `packages/ui/README.md`. `plugins/weight` is a complete real example, and `plugins/example` exercises every SDK feature.

Read `AGENTS.md` first. Its hard rules apply in full:
- no personal data in code or fixtures;
- AI caps;
- never commit `data/` or `secrets/`.

Its "Built for one, ready for two" rules apply too. What they mean for a plugin is listed in "Built for one, ready for two", just before "Data rules (ADR-0020)".

## 1. Settle the design with the user
Ask, in one short round, about anything you can't work out:
- **Id**: lowercase words joined by "-", such as `sleep` or `hue-lights`. It names the folder, every action, event and job (`<id>.<name>`), its tables (`<id>_…`), its token scope (`plugin:<id>`) and its widget URL (`widget.html#/<id>`). Changing it later means aliases, so get it right now.
- **Name** as shown, and **family**:
  - `glass` is translucent and soft (like hue or meal);
  - `panel` is a dashboard with mono numbers (like weight or WHOOP).
- **What it shows and does**:
  - read actions and actions that change something;
  - which the assistant may call as tools;
  - what events the widget needs live, and the named events other portals would listen to: what happens in it ("logged", "checked", "rang").
- **Data source**:
  - a file;
  - an API, which needs a secret (`ctx.secrets`) and maybe an OAuth sign-in on a fixed port (`ctx.loopback`, ADR-0016); an unofficial one that can break without notice gets the manifest's `experimental`: one sentence on why, ending with a full stop, at most 300 characters;
  - another plugin.
- **AI**: does it call Claude? Which model, and how many tokens at most? Every call counts against the home's caps: by default $1 a day, $15 a month and no lifetime cap, plus $0.50 a day per plugin (ADR-0023). A call that names no `model` runs on Haiku, the cheapest (`DEFAULT_MODEL` in `apps/core/src/ai/service.ts`); name a bigger one (`AI_MODELS` in `@silas/sdk`) only when the job needs it.

## 2. Scaffold
```bash
pnpm new:plugin <id> --name "Name" --family glass --description "One line." [--command] [--alert] [--table] [--dev-only] [--no-install]
```
This writes `plugins/<id>/`, runs `pnpm install` to link it (unless `--no-install`), and updates `apps/core/src/plugins/plugins.gen.ts` and `apps/ui/src/widgets.gen.ts`. The result passes `pnpm check` as it is. It holds a placeholder `<id>.status` action, a `<id>.updated` event, one named event (`<id>.refreshed`, or `<id>.added` with `--table`) and a `<id>.refresh` job: replace them with the real ones, and keep the shape. The options add:
- `--command`: a Telegram command, `/<id>` (with `_` for `-`), that shows the status (ADR-0014);
- `--alert`: `<id>.reminder`, sent by an evening job `<id>.remind`, off until the owner turns it on (ADR-0015);
- `--table`: `<id>_days` in `server/schema.ts`, its first migration in `migrations/`, `drizzle.config.ts`, the `db:generate` script and the `drizzle-orm` and `drizzle-kit` catalog entries in `package.json`, `migrations` in `definePlugin`, and an `<id>.add` action that writes it;
- `--dev-only`: `devOnly: true` in the manifest, for examples and fixtures;
- `--no-install`: skips `pnpm install`, for when you run it yourself afterwards (several plugins in a row, or no network); the plugin isn't linked into the workspace until you do.

## 3. Contract (`contract.ts`)
The contract is what the widget, the assistant (as Claude tools) and HTTP callers see. It's plain zod, so the widget imports it too: never import `node:*` or `server/` here (`pnpm check` refuses it).
- **Names:** `<id>.<camelCaseName>`, at most 64 characters. They are public: once merged, renaming one needs an alias.
- **Describe the tools for Silas.** Every action is a tool unless it says `tool: false`, and Silas picks a tool by its description alone. Say what it returns or changes and when to use it, in the words the owner would use, and name the tool to call first when there is one (`hue_status` before `hue_paint`). `pnpm check` refuses a description under 8 words or the scaffold's old placeholder, and a top-level input field without `.describe()`.
- **Inputs:** always a `z.object`. Give every field `.describe('…')`, because that text is what Claude reads. Limits such as `.min()`, `.max()` and `.default()` still apply on the server, and are written into the tool description.
- **A photo for the chat:** a top-level `chatPhoto: ChatPhoto` in an action's output is sent to the Telegram chat when the assistant calls it, and Claude sees a note instead of the bytes.
- **Action options:**
  - `mutates: true` for anything that changes state;
  - `tool: false` for actions Claude should never call. An action that calls `ctx.ai` must be one: core refuses `ctx.ai` during an assistant tool, MCP or automation call (#138), so give Silas a tool that returns data instead;
  - `timeoutMs` for slow ones (30 s by default).
- **Events:** retained by default, so a widget that opens late gets the last value; set `retain: false` for one-off signals. Core checks every payload on emit: a field outside the schema, or a missing or ill-typed one, is logged as `event refused` at error level in the portal's log, and nothing is sent; the call itself goes on. In tests, `fakeContext()` throws a `PayloadError` for it.
  - `<id>.updated` is for the portal's own widget, and may carry what the widget shows, within its tables' class.
  - **Named events** (ADR-0026) are every other event: what happened, for other portals, automations and nudges, such as `weight.logged`, `meal.checked` or `ring.ding`. Their payload is one flat, plain `z.object()` (not loose, no `.catchall()`) of ids (`EventId`), numbers, switches, enums, dates (`z.iso.date()`) and times (`z.iso.datetime()`, `z.iso.time()`): no other strings, lists or objects, and never a personal value (a weight, a name, a note). Core refuses another shape at startup.
  - `pnpm check` asks every plugin for at least one named event, or for the manifest's `noNamedEvents`: one sentence on why nothing happens in it that another portal would wait for. List each event and its payload in the README.
  - **What a payload carries** (#155): ids, kinds, counts, times and state, never personal values (a name, a weight, a note, a room name in a named event). Another portal that needs more calls your actions.
  - **Renaming one:** give the new event `aliases: ['<id>.oldName']`, so portals that listen to the old topic keep working (rule 9 in `AGENTS.md`).
- **Listening to another portal** (ADR-0026, #156): list its exact topics in the manifest's `listens` (`listens: ['ring.ding']`; no wildcards), and add `definePlugin({ listeners: [defineListener({ topic, description, run: async (event, ctx) => … })] })`. Parse `event.payload` with a zod schema of your own; never import the other plugin's contract or files (`pnpm check` refuses it, and an unknown topic). Core runs a listener after the emit returns, one event at a time, within 30 s, at most once: tolerate a lost or repeated event. It gets no AI (`ctx.ai` refuses with `no_ai`); write to your own tables and emit your own events. A chain of listeners stops at depth 5. Test it with `fakeEvent(topic, payload)` from `@silas/sdk/testing`.
- **Calling another portal** (ADR-0026, #157): list its exact action names in the manifest's `uses` (`uses: ['hue.lightFor']`), then `await ctx.call('hue.lightFor', input, { output: z.object({ … }) })` with a zod schema of your own. Catch `ActionError` for the target's refusals (`portal_off`, `needs_ok`, `loop`, …). From a job or a listener you reach only reads; a write needs the owner (a widget click, a Telegram command, or an automation they switch on). Test it with `fakeContext({ calls: { 'hue.lightFor': () => ({ … }) } })` and check `fake.called`.
- **Times:** ISO strings (`z.iso.datetime()`), in UTC. For daily records, store `ctx.dayOf()` alongside.
- **The owner's day for the widget:** an action whose answer the widget counts days from ("in 6 days", "Today") answers `today: ctx.dayOf()` beside its rows, and the widget counts from that, never from its window's clock (`people.list` and `people.upcoming` in `plugins/people/contract.ts`).

## 4. Server (`server/index.ts`)
- Write each action as `implement(contract, (input, ctx) => …)`. Input arrives checked, and output is checked against the contract.
- **An action whose input is only an id** (`{ id }` for remove, done, update) gets a third argument, `{ describe: (input, ctx) => … }`: one plain line for what that input names (a task's title), or null. Core shows it beside the call when it waits for the owner's OK (a plan's item, #992). It only reads, calls no AI and has 2 seconds.
- **Expected failures:** throw `ActionError(code, message, status)`; the message reaches the user. Anything else becomes a generic 500 and a log line.
- **Use only `ctx`** for the clock, the owner and the AI:
  - `ctx.now()`, never `new Date()`;
  - `ctx.owner()` for name, time zone and units;
  - `ctx.dayOf()`;
  - `ctx.emit(event, payload)`, only for this plugin's own events; other portals' events reach you through `listens` and a listener (see "Events" above);
  - `ctx.dropRetained(event)` takes one of the plugin's own retained events off the bus, and out of the automations' conditions, as a sense's "Delete everything" does (ADR-0036, `plugins/presence`);
  - `ctx.ai.ask()` or `ctx.ai.askJson(schema, …)`, and `ctx.ai.usage()`;
  - `ctx.exports.write(path, data)` for readable copies in the owner's export folders, if they set any; by default there are none and the database is the only copy (atomic, `.bak`; ADR-0013);
  - `ctx.secrets` for the plugin's own secrets (`tokens` is stored as `<id>.tokens`). Use `rotate()` for tokens that change on every refresh (ADR-0016). The owner stores one the plugin can't get itself, like an API key, with `cli secrets set <id>.<name>` (the value on stdin), so say which in its README and its "not set up" error;
  - `ctx.blobs` for images and MP4 videos (photos, clips), named by their SHA-256, with what they belong to in your tables. Widgets get them through an action. An images-only plugin puts with `{ types: IMAGE_BLOB_TYPES }` (ADR-0016);
  - `ctx.loopback.receive()` for an OAuth sign-in whose redirect URI is a fixed loopback port: list the port in the manifest's `callbackPorts`. Core opens the page, checks the `state` and hands you the callback's query (ADR-0016);
  - `ctx.proposals.propose({ kind, title, why, payload })` to suggest a rule or an automation for the owner's inbox (#148): nothing applies until the owner approves it;
  - `ctx.log`, with ids, counts and durations only, never personal text;
  - `ctx.signal`, passed on to `fetch` and other slow work.
- **Nothing user-specific in code:** no user folders, time zones or names (`pnpm check` refuses them). Paths come from environment variables a tool already defines (like `CODEX_HOME`), from `os.homedir()`, or from `ctx.dataHome` for a file a tool outside core leaves in the data home (like `claude-limits.json`).
- **Jobs:** `defineJob({ name, schedule, catchUp, quiet, run })`. The cron schedule runs in the owner's time zone; a sixth field gives seconds (`*/10 * * * * *`). Use `catchUp: false` for jobs that only refresh something, and `quiet: true` for jobs that run every few seconds, so their runs log at debug.
- **Alerts** (ADR-0015), when something should reach the owner unasked ("the kitchen has been on for 3 hours"): `defineAlert({ name, title, description, options, onButton })` in `definePlugin({ alerts })`, then `ctx.alerts.raise(alert, key, { text, buttons })` from a job and `ctx.alerts.resolve(alert, key)` once it's over. Core sends it over Telegram once per key, and holds repeats back after a press: `onButton` answers with a text and `snoozeMinutes`, `mute` or `resolve`. Keys are ids, never text. Options are numbers and switches with defaults and a `.describe()`; the owner edits them on the hub's Silas page. `plugins/example` has one, and `apps/core/README.md` ("Alerts") has the details.
- **Telegram commands** (ADR-0014), for things the owner asks often, with no AI: `defineCommand({ command, description, run, claim? })` in `definePlugin({ commands })`. `run` answers `{ text, buttons?, photo? }`; a `photo` (JPEG or PNG) is sent with the text as its caption. A command's `photo: { claim, run, fallback? }` takes photos by their caption; a `fallback` claim is asked after every other portal's.
- **Keeping every door photo** (ADR-0041): `definePlugin({ keepPhoto })` gets every photo core fetched, before any claim. Only a portal on `PHOTO_KEEPERS` may have one (`pnpm check`); Photos is the one.
- **Tables** (ADR-0012), when the plugin keeps data of its own. They follow the data rules at the end of this skill:
  - define them in `server/schema.ts` with `drizzle-orm/sqlite-core`, each named `<id>_…` (`-` becomes `_`); `pnpm check` refuses others;
  - `pnpm new:plugin --table` already wrote the rest: `drizzle.config.ts`, the `"db:generate": "drizzle-kit generate"` script, the `drizzle-orm` and `drizzle-kit` catalog entries in `package.json`, a first migration for `<id>_days` and `migrations: new URL('../migrations/', import.meta.url)` in `definePlugin`. A plugin scaffolded without it copies them from `plugins/example`;
  - what is left: after each change to `server/schema.ts`, run `pnpm --filter @silas/plugin-<id> db:generate --name <what>` and commit `migrations/`. Never edit a merged migration;
  - a change that both adds and drops columns (allowed only with an ADR, data rule 9) is two generates, as `plugins/todo/migrations/…_days` and `…_drop-rest` are: first the schema with the new columns and the old ones still there, with the SQL that moves the data written into that migration by hand; then the schema without the old columns. One generate for both makes drizzle-kit stop and ask whether each column was renamed;
  - query through awaited `ctx.db` calls, as `plugins/example` does (copy its calls, not its table, which is older than the data rules).
- **Being found by Silas** (#140): a message carries only the tools of the portals it names. The manifest's `keywords` list generic words besides the name (`'lamp'`, `'scene'`: lowercase, one to three words each). Words from the owner's data, such as room or habit names, come from `definePlugin({ terms: (ctx) => [...] })`: core asks once, and again after the plugin emits `<id>.updated`. `plugins/hue` and `plugins/quit-that` have both.
- **State** (#206): `definePlugin({ status: (ctx) => … })` answers `READY`, `needsSetup(step)` with the one step the owner takes ("Store the key with `cli secrets set <id>.key`.", "Press Connect in the widget."), or `failing(cause)` while it is set up but doesn't work. Derive it from what the plugin stored (its secrets, its tables, what its last job saw), never the network: core asks within 1 second. A portal that needs setup offers Silas none of its tools, and `cli doctor` and the hub show the step. The actions that can't run yet throw `NotSetUpError(step)` with the same step; the hook may throw it too. `pnpm check` asks every plugin for the hook; one with nothing to connect answers `READY`. `plugins/hue`, `plugins/whoop` and `plugins/ring` have real ones.
- **Its face in the desktop scene** (#388, ADR-0030): the manifest's `scene: { glyph, glance }`. `glyph` is one of `lamp`, `bulb`, `door`, `dish`, `scale`, `band`, `frame`, `chain`, `jar`, `hourglass` or `generic` (the scaffold's). `glance` lists up to eight views `{ id, label, shape }`, `shape` one of `line` (value, state text, tone), `still` (an image blob id of its own, a caption, a state word; never a video), `graph` (up to 60 points, one value, one change) or `due` (a title, a time or null, a state word); each needs `definePlugin({ glance: (viewId, ctx) => payload })`, from its own tables only, within 1 second, no network, no AI. Text is cut to 80 characters. A view has no action and no button. A portal with a widget gets a free `line` view (its state words and daily line) unless it declares a `line` of its own. Core serves them at `GET /v1/portals/<id>/glance[/<view>[/still]]` and drops a cached payload on `<id>.updated`. `pnpm check` refuses an unknown glyph or shape, an id used twice, and views without the hook. Share the payload function with the widget (`plugins/ring/glance.ts`), so the widget and the scene can't drift.
- **A card in a slot** (ADR-0032): a view with `shape: 'card'` has no payload and needs no hook; the UI module exports `cards: { <view id>: Component }` beside its default, drawn in a slot window under the portal's own token with `useSlotCard().expand` to open the body below. Keep it to a tile's size (288 by 80 px at the console's full width: a third of the 880 px panel less its 8 px gaps, by `TILE_H` in `apps/ui/src/scene/console.ts` and `apps/desktop/src-tauri/src/layout.rs`; narrower on a work area under 928 px wide, where the panel is the work area's width less 48; the frame's header included), and never call `widget_fit`; `plugins/example/ui/index.tsx` (`TallyCard`) is the pattern. The owner picks a card in the hub; it never fills a slot by default.
- **Portal master** (ADR-0025): every portal that isn't `devOnly` has one; `pnpm check` refuses one without. `master: defineMaster({...})` in the manifest has six parts: `knows` (catalog entries), `wants` (a zod object of numbers, switches, enums or `HH:MM` times, each with a `.describe()`, each defaulting to no goal: `null` or off), `watches` (always empty: core and `pnpm check` refuse an entry; default automations go in `definePlugin({ automations })`, below), `nudges` (only the ones the owner asked for, shipped off), `may` (`auto`, `ask` or `never` per own action; a write never ships as `auto`) and `learns`. Beside it, `definePlugin({ knows: { dailyLine(day, ctx), met?(want, day, ctx) } })`: one line of at most 140 characters or null, deterministic, from its own tables only, no AI, within 1 second; test it. Personal goals never go in code: the owner sets them with `cli masters set` or the hub. `plugins/example` uses every part.
- **Default automations** (#109, #160), only where the owner asked for one: trigger → conditions → actions that core runs with no AI. Build each with `defineAutomation({ id, title, description, spec })` and pass them in `definePlugin({ automations })`; ids are `<id>.<name>`. They always ship off: core stores each one off, and the owner switches it on and sets its params (`cli automations on <id>`, `cli automations set <id> <param>=<value>`). A spec names only the plugin's own events, alerts and actions, or its `listens` and `uses`, and no action with `automatable: false`; core's registry refuses a spec that breaks this at load (`pnpm check` runs the same check), and core checks another portal's actions again when it loads the automation. Inputs are plain JSON and never hold a credential; what the owner picks, like a room or a time, is a param. `plugins/hue/server/automations.ts` has two, and `plugins/ring/server/automations.ts` one that calls Hue through `uses`. Test them like Hue's ("Hue's defaults" in `apps/core/test/first-automations.test.ts`): `testApp({ plugins, now, automations: true })`, switch one on, move the fake clock, check what changed and that no AI was called, and that each ships off.
- **Make sources testable:** export a factory, like `huePlugin({ ... })`, and keep the default export as the instance core loads.
- **Maths and words the server and the widget share** go in a pure module at the plugin's root (no `node:*`, no `ctx`, today passed in): `plugins/people/dates.ts` holds the days, the ages and the labels its body, its Telegram command and its nudge text all use, and `plugins/people/match.ts` the search its body runs as the owner types and Silas's tool runs on the server.
- **A file the owner picks** (a contacts file, an export) is read and parsed in the body by a pure parser whose output type holds only the fields kept, and only the rows the owner ticks go to a `tool: false`, `automatable: false` action (`plugins/people/vcard.ts`, `people.import`): the file never reaches core whole.

## 5. Widget (`ui/index.tsx`)
- **Default export:** one component, inside `<WidgetFrame family="…" title="…">`. Use the design system (`@silas/ui`: `Card`, `Stat`, `ProgressBar`, `Dial`, `Sparkline`, `Toggle`, `Slider`, `Button`, `StaleBadge`, and the charts `BarChart`, `ComboChart`, `Heatmap` and `TimeSeries` with `Legend` and `RangePicker`; the full list is `packages/ui/src/index.ts`), not hand-made styles. `WidgetFrame`'s `width` is the content width in pixels; the frame adds its padding and shadow room.
- **One-line words:** pass `compact={{ value, state, tone }}` to `WidgetFrame`, from what the widget already fetches: the one value and state text in the table of `docs/design/v1-screens.md` section 2, "--" with no data, and `COMPACT_STATE_TEXT` / `COMPACT_STATE_TONE` for setup, failing, offline and empty. Since ADR-0039 nothing on the desktop draws them (the frame's header is the title and `subtitle`, and the body is always shown whole; #793 settles the prop). What the rail and a Glance tile show is the portal's `line` glance: the free one (its state words and daily line, `freeLine` in `packages/sdk/src/glance.ts`) unless the manifest declares a `line` view of its own, as `plugins/red-light` does.
- **Portal page (#468):** in the scene, the frame's "Open the full page" control pops the body out onto the hub screen; with nothing done it sits there in a centred column at most 720 px wide. To use the room, read `const { page } = useWidgetPage()` (`@silas/ui`) and pass `page={page ? 'wide' : undefined}` to `WidgetFrame` for the full width (its `width` is then ignored there), then lay out the wider body when `page` is true; `plugins/example/ui/index.tsx` is the pattern.
- **Testing the page:** wrap the widget in `<WidgetPageContext.Provider value={{ page: true, popIn: () => undefined }}>`; the frame then draws the "Back" control (`plugins/example/test/widget.test.tsx`).
- **Data:**
  - `useQuery(action, input, { refreshOn: [event] })` to load;
  - `useLatest(event)` for live values;
  - `useAction(action, { invalidates })` for changes.
- **Status and owner:** always show a `StaleBadge` driven by the data's time and `useConnection() === 'offline'`. Use `useOwner()` to show times and units the owner's way.
- **Imports:** never Node modules or `server/` (`pnpm check` refuses them).

## 6. Tests (`test/`)
- **Synthetic data only:** never copy real data into fixtures.
- **Server:** `fakeContext({ now, owner, usage, reply, json, db, files, secrets, blobs, loopback, alertsOff, dataHome })` from `@silas/sdk/testing`. Run actions and jobs directly, and parse their output with the contract. For tables, pass `db: testDb(plugin.migrations)` from `@silas/sdk/testing/db`. `files` is the fake export folder (`"Name/x.csv"` → bytes) that `ctx.exports` reads and writes. `secrets` (by short name) and `blobs` (by id) are maps the fakes read and write. `loopback` plays the OAuth provider: it gets the sign-in URL and returns the callback's query.
- **Widget:** `// @vitest-environment jsdom`, plus `MockCore` (`handle`, `emit`, `owner`, `disconnect`) inside a `CoreProvider`. Pin the clock with `vi.useFakeTimers({ toFake: ['Date'] })` when the widget shows times.
- **Files and logs:** use temporary folders, like `plugins/hue/test/daily.test.ts` does.
- **A nudge that reads a want** (`startAt: { want }`, `met`, `nudgeText`): test the hooks as plain functions in the plugin (`plugins/people/test/remind.test.ts`), and the send once on the engine with `testApp` and a fake clock (`apps/core/test/people.test.ts`).

## 7. Check, try, ship
1. `pnpm check`. It runs the plugin checks (`scripts/check-plugins.ts`), the plugin lists, personal values, format, lint, types and tests.
2. `pnpm dev`, then open `http://127.0.0.1:5173/widget.html#/<id>`. Try the widget against a real dev core, and call actions with the bootstrap token if needed.
3. **Try it with Silas** in the terminal chat: `pnpm dev:chat` (with `pnpm dev` stopped: they share the dev home) drives core's real dispatcher with no network (`docs/testing/telegram-door.md`).
   - `/help` lists the command; run it, and press its buttons with `:p <n>`.
   - Alerts: switch one on with `pnpm dev:chat alerts on <id>.<alert>`, then raise it with `:job <name>` or `:action <name> [json]`.
   - Words go to Silas. The fake AI doesn't choose tools, so for one real check of your descriptions run `pnpm dev:chat --real-ai` (the dev key, capped) and ask the way the owner would.
   - Then, on the phone, `pnpm dev:bot` runs the same code on the dev bot.
4. If the hub or app pages changed, also run `pnpm --filter @silas/app e2e`.
5. Write the plugin's `README.md`: what it shows, its actions, events (each named event with its payload) and jobs, and where its data comes from.
6. Open one PR for the plugin (branch, Conventional Commit title). Never commit to `main`.
7. **Install it** once it has merged: build with `pnpm desktop build`, then run `& "<stage>\install.cmd"` in a tab of the owner's Terminal panel and read it to "Healthy", with `<stage>` the folder it staged (AGENTS.md, "Install it yourself"; `docs/install.md`). Tell the owner which build is installed. Their terminal has no pnpm, so never run a `pnpm` command there.

## What a portal declares (ADR-0025, ADR-0026)
What other portals, automations and Silas can rely on, one line each; the steps above say how to build them, and core's registry checks them at load and in `pnpm check`.
- **Events** (`defineEvent`, ADR-0026): the state its own widget shows, `<id>.updated` (`WIDGET_EVENT_NAME`), retained (`retain`) so a late widget gets the last value; and named events (`isNamedEvent`: every other topic) for other portals, automations and nudges, with a flat payload of ids (`EventId`), numbers, switches, enums, dates and times, or `noNamedEvents` saying why it has none.
- **Actions** (`defineAction`): `mutates` when it changes something (default false), `tool` to offer it to Silas (default true), and `automatable` to let an automation call it (default true; false for an input that could hold a credential, or an action only a widget can use). An action that `mutates` and also lists through the same input says which inputs only read with `reads: (input) => boolean`, so a turn that holds every change (the desktop's plan, an old message) still runs its list (#989).
- **`uses`** (manifest, ADR-0026): other portals' exact action names it calls with `ctx.call`; none of its own, `assistant.*` or `core.*`.
- **`listens`** (manifest, ADR-0026): other portals' exact named-event topics its listeners (`defineListener`) take; no wildcards and no `<id>.updated`.
- **`may`** (`defineMaster`, ADR-0025): `auto`, `ask` or `never` (`MAY_LEVELS`) per own action; unlisted, a read is `auto` and a write `ask` (`defaultMay`), and a write never ships as `auto`.
- **`knows.catalog`** (`defineMaster`, ADR-0025): what the portal knows besides its daily line, as catalog entries (#106) of one line each, at most `MAX_MASTER_ITEMS` (20) of at most `MAX_MASTER_TEXT_CHARS` (120) characters.

## Built for one, ready for two (`AGENTS.md`)
The app is for one owner now, and a second person later should mean packaging, not a rewrite. These are the twelve rules in `AGENTS.md`, as they apply to a plugin. Each says what `pnpm check` does about it today; "review" means nothing automatic does.
1. **One owner per data home:** no user ids anywhere (data rule 1). Review.
2. **Nothing personal in code:** names, accounts, chat ids, URLs, machine names, locations and keys come from `ctx.owner()`, the plugin's own settings and `ctx.secrets`, never from code. An environment variable may only say where something is on this machine, such as another tool's folder. `pnpm check` refuses Windows user folders, time zones outside tests and, when the checkout has `profile.local.json`, the owner's name; the rest is review.
3. **An outside account is a connection:** its key or token lives in `ctx.secrets`, stored with `cli secrets set <id>.<name>` or by the plugin's own sign-in. Review.
4. **Setup is commands with a short doc:** the plugin's README says exactly what the owner runs. Review.
5. **An empty data home boots healthy:** with nothing set up, every portal's state is `ready` or `needs-setup` with its step, and every read action that needs no input and every job, of every plugin that ships, works or throws an `ActionError` (`NotSetUpError` for a missing connection) that asks for the connection. Never an unexpected error, and never an error-level log line. `pnpm check` and CI test this for every plugin (`apps/core/test/empty-home.test.ts`).
6. **Don't assume the owner's accounts:** a plugin whose service the owner doesn't use sits quietly: no alerts, no AI calls, no noise in the log. Review; a per-owner switch isn't built yet.
7. **Per home:** keys, AI caps, the bot and the relay belong to the home. A plugin uses core's AI service and bot, and never brings its own Claude key, AI cap, bot or relay. Review.
8. **Owner data lives in the database:** what the owner sets and what Silas learns go in your tables, never in files beside the code. Review.
9. **Versioned contracts:** keep the manifest's `apiVersion` at the SDK's (`SDK_API_VERSION`). A merged action, event or job name is public, and renaming one needs an alias. `pnpm check` refuses a wrong `apiVersion` and a name without its `<id>.` prefix.
10. **One async door:** data rule 10. `pnpm check` refuses synchronous calls, callback transactions and SQLite drivers (`scripts/lib/check-plugins.ts`).
11. **Talk through core:** never import another plugin's files or read its tables. Listen to another portal's events through `listens` and a listener (#156); call its actions through `uses` and `ctx.call` (#157). `pnpm check` refuses tables without your prefix, imports of another plugin and unknown `listens` topics or `uses` names, and at run time `ctx.emit` takes only your own events and `ctx.call` only your `uses`.
12. **A portal master, nothing unasked, defaults off:** a plugin ships no automation, nudge or goal the owner did not ask for ("it ships off" is not a licence; the owner makes their own by asking Silas, or in Red Light for a light rule). The ones it does ship start off, and the owner turns them on. Neither a default automation nor a nudge has an on switch in code: core starts both off. Core and `pnpm check` refuse a want that doesn't default to no goal and a write that `may` ships as `auto`.

## Data rules (ADR-0020)
Every new table and column follows these twelve rules. Some older plugins break a few (the ADR lists them as known exceptions), so copy the rules, not an old table.
1. **One owner per data home:** no `user_id` columns or tenant keys.
2. **Own tables only:** your `<id>_…` tables and your own migrations (`pnpm check` refuses other names). Never read or write another plugin's tables: use its actions and events, or the shared timeline once it exists (#105).
3. **Findable by id:** keep everything in your tables, `ctx.blobs` and `ctx.secrets`, so all of the plugin's data can be exported or deleted as one.
4. **Ids:** a UUIDv7 as text for rows created over time. The SDK gets one id helper with the first table that needs it: add it there, not in the plugin. A natural key (one row per day, an outside id, a single settings row) is fine. No new autoincrement keys.
5. **Times:** UTC ISO text, `ctx.now().toISOString()`. Every table has `created_at` and `updated_at`; other moments are `<what>_at`. Per-day data also stores `day` from `ctx.dayOf()`.
6. **Units:** standard units (kg, cm, °C, ms, percent as 0 to 100; money as whole minor units plus a currency code, never a float). Put the unit in the column name (`weight_kg`), or in a column beside the value when it can differ by row. Convert only for display, with the owner's units.
7. **Files in blobs:** rows hold blob ids. A JSON column is only for a small value that is always read whole.
8. **Sensitivity class:** say each table's class in the README (`general`, `health`, `finance`, `media` or `activity`) until the catalog takes it over (#106). Secrets go only in `ctx.secrets`. `activity` is where the owner is and what the owner is doing (ADR-0036): a sense keeps raw readings (a coordinate, a device address, an app's name, a window title) 24 hours at most and never lets them leave its own tables; its events and derived rows carry ids, times, numbers, switches and enums only, and derived rows go after 400 days.
9. **Migrations only add:** tables, columns and indexes, and a new column is nullable or has a default. Never edit a merged migration. A drop, a rename, a table rebuild or rewriting rows so that information is lost needs an ADR; a rename is done as add, copy and keep.
10. **Awaited calls only:** `await ctx.db.select()…`, never `.all()`, `.get()`, `.run()`, `.values()` or `ctx.db.transaction(…)`, and never import `node:sqlite`. Writes that must land together go through `await ctx.db.batch([...])`: built statements (not awaited), which core runs in order in one transaction. A batch is built before it runs, so when a write depends on what you read, read first and give the write its own guard (a `WHERE` or an `ON CONFLICT`). `pnpm check` refuses the rest.
11. **Portable SQLite:** no `ATTACH`, extensions or custom SQL functions.
12. **Copies stay home:** stored data leaves the data home only through `ctx.exports` (folders the owner set), core's backups and an export the owner asks for.
