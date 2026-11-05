---
name: create-plugin
description: How to build a WidgetButler plugin on the new platform (plugins/<id>/ with a contract, server actions, events and jobs, a React widget and tests), including porting a v0.1 widget in shadow mode. Use whenever asked to add a widget, a plugin or a feature area, or to port a legacy widget. Not for fixing a legacy v0.1 widget (that's create-widget).
---

# Create a plugin

A plugin is one folder, `plugins/<id>/`, holding everything for one area: its contract, its server code (actions, events, jobs), its widget and its tests. Core compiles plugins in, so there is no runtime loading. The pieces are explained in `apps/core/README.md` ("Plugins", "AI", "Owner profile"), `packages/sdk/README.md` and `packages/ui/README.md`. `plugins/usage` is a complete real example, and `plugins/example` exercises every SDK feature.

Read `AGENTS.md` first. Its hard rules apply in full:
- no personal data in code or fixtures;
- AI caps;
- never commit `data/` or `secrets/`;
- the legacy edit policy.

## 1. Settle the design with the user
Ask, in one short round, about anything you can't work out:
- **Id**: lowercase words joined by "-", such as `sleep` or `hue-lights`. It names the folder, every action, event and job (`<id>.<name>`), its tables (`<id>_…`), its token scope (`plugin:<id>`) and its widget URL (`widget.html#/<id>`). Changing it later means aliases, so get it right now.
- **Name** as shown, and **family**:
  - `glass` is translucent and soft (like usage, hue or meal);
  - `panel` is a dashboard with mono numbers (like weight or WHOOP).
- **What it shows and does**:
  - read actions and actions that change something;
  - which the assistant may call as tools;
  - what events the widget needs live.
- **Data source**:
  - a file;
  - an API, which needs a secret (`ctx.secrets`) and maybe an OAuth sign-in on a fixed port (`ctx.loopback`, ADR-0016); an unofficial one that can break without notice gets the manifest's `experimental`: one sentence on why, ending with a full stop, at most 300 characters;
  - another plugin;
  - v0.1's files (read only, through `ctx.legacyRoot`).
- **AI**: does it call Claude? Which model, and how many tokens at most? Every call counts against the $1 a day, $5 a month and $5 total caps, plus $0.50 a day per plugin.
- **Porting a v0.1 widget?** Then read its skill (`.claude/skills/<key>-widget`) and its code first, and see step 7.

## 2. Scaffold
```bash
pnpm new:plugin <id> --name "Name" --family glass --description "One line."
```
This writes `plugins/<id>/`, runs `pnpm install` to link it, and updates `apps/core/src/plugins/plugins.gen.ts` and `apps/ui/src/widgets.gen.ts`. The result passes `pnpm check` as it is. It holds a placeholder `<id>.status` action, a `<id>.updated` event and a `<id>.refresh` job: replace them with the real ones, and keep the shape.

## 3. Contract (`contract.ts`)
The contract is what the widget, the assistant (as Claude tools) and HTTP callers see. It's plain zod, so the widget imports it too: never import `node:*` or `server/` here (`pnpm check` refuses it).
- **Names:** `<id>.<camelCaseName>`, at most 64 characters. They are public: once merged, renaming one needs an alias.
- **Inputs:** always a `z.object`. Give every field `.describe('…')`, because that text is what Claude reads. Limits such as `.min()`, `.max()` and `.default()` still apply on the server, and are written into the tool description.
- **A photo for the chat:** a top-level `chatPhoto: ChatPhoto` in an action's output is sent to the Telegram chat when the assistant calls it, and Claude sees a note instead of the bytes.
- **Action options:**
  - `mutates: true` for anything that changes state;
  - `tool: false` for actions Claude should never call (for example, actions that call the AI themselves);
  - `timeoutMs` for slow ones (30 s by default).
- **Events:** retained by default, so a widget that opens late gets the last value; set `retain: false` for one-off signals. Payloads are checked on emit.
- **Times:** ISO strings (`z.iso.datetime()`), in UTC. For daily records, store `ctx.dayOf()` alongside.

## 4. Server (`server/index.ts`)
- Write each action as `implement(contract, (input, ctx) => …)`. Input arrives checked, and output is checked against the contract.
- **Expected failures:** throw `ActionError(code, message, status)`; the message reaches the user. Anything else becomes a generic 500 and a log line.
- **Use only `ctx`** for the clock, the owner and the AI:
  - `ctx.now()`, never `new Date()`;
  - `ctx.owner()` for name, time zone and units;
  - `ctx.dayOf()`;
  - `ctx.emit(event, payload)`, only for this plugin's own events;
  - `ctx.ai.ask()` or `ctx.ai.askJson(schema, …)`, and `ctx.ai.usage()`;
  - `ctx.exports.write(path, data)` for readable copies in the owner's export folders, if they set any; by default there are none and the database is the only copy (atomic, `.bak`, refused in shadow mode; ADR-0012, ADR-0013);
  - `ctx.secrets` for the plugin's own secrets (`tokens` is stored as `<id>.tokens`). Use `rotate()` for tokens that change on every refresh. Changing one is refused in shadow mode, so v0.1 keeps a rotating token until the cutover (ADR-0016);
  - `ctx.blobs` for images and MP4 videos (photos, clips), named by their SHA-256, with what they belong to in your tables. Widgets get them through an action. An images-only plugin puts with `{ types: IMAGE_BLOB_TYPES }` (ADR-0016);
  - `ctx.loopback.receive()` for an OAuth sign-in whose redirect URI is a fixed loopback port: list the port in the manifest's `callbackPorts` (never 8765 or 8766). Core opens the page, checks the `state` and hands you the callback's query (ADR-0016);
  - `ctx.log`, with ids, counts and durations only, never personal text;
  - `ctx.signal`, passed on to `fetch` and other slow work.
- **Nothing user-specific in code:** no user folders, time zones or names (`pnpm check` refuses them). Paths come from `ctx.legacyRoot`, from environment variables a tool already defines (like `CODEX_HOME`), or from `os.homedir()`.
- **Jobs:** `defineJob({ name, schedule, catchUp, mode, quiet, run })`. The cron schedule runs in the owner's time zone; a sixth field gives seconds (`*/10 * * * * *`). Use `catchUp: false` for jobs that only refresh something, `mode` for jobs that belong to one side of a cutover (step 7), and `quiet: true` for jobs that run every few seconds, so their runs log at debug.
- **Alerts** (ADR-0015), when something should reach the owner unasked ("the kitchen has been on for 3 hours"): `defineAlert({ name, title, description, options, onButton })` in `definePlugin({ alerts })`, then `ctx.alerts.raise(alert, key, { text, buttons })` from a job and `ctx.alerts.resolve(alert, key)` once it's over. Core sends it over Telegram once per key, and holds repeats back after a press: `onButton` answers with a text and `snoozeMinutes`, `mute` or `resolve`. Keys are ids, never text. Options are numbers and switches with defaults and a `.describe()`; the owner edits them on the hub's Assistant page. In shadow mode nothing is sent: v0.1 keeps its alert until the cutover. `plugins/example` has one, and `apps/core/README.md` ("Alerts") has the details.
- **Telegram commands** (ADR-0014), for things the owner asks often, with no AI: `defineCommand({ command, description, run, claim? })` in `definePlugin({ commands })`. `run` answers `{ text, buttons?, photo? }`; a `photo` (JPEG or PNG) is sent with the text as its caption.
- **Tables** (ADR-0012), when the plugin keeps data of its own:
  - define them in `server/schema.ts` with `drizzle-orm/sqlite-core`, each named `<id>_…` (`-` becomes `_`); `pnpm check` refuses others;
  - copy `plugins/example/drizzle.config.ts`, add its `"db:generate": "drizzle-kit generate"` script and the `drizzle-orm` and `drizzle-kit` catalog entries to `package.json`;
  - run `pnpm --filter @widgetbutler/plugin-<id> db:generate --name <what>` and commit `migrations/`. Never edit a merged migration;
  - pass `migrations: new URL('../migrations/', import.meta.url)` to `definePlugin`, and query through `ctx.db`.
- **Make sources testable:** export a factory, like `usagePlugin({ codexSessions })`, and keep the default export as the instance core loads.

## 5. Widget (`ui/index.tsx`)
- **Default export:** one component, inside `<WidgetFrame family="…" title="…">`. Use the design system (`@widgetbutler/ui`: `Card`, `Stat`, `ProgressBar`, `Dial`, `Sparkline`, `Toggle`, `Slider`, `Button`, `StaleBadge`), not hand-made styles.
- **Data:**
  - `useQuery(action, input, { refreshOn: [event] })` to load;
  - `useLatest(event)` for live values;
  - `useAction(action, { invalidates })` for changes.
- **Status and owner:** always show a `StaleBadge` driven by the data's time and `useConnection() === 'offline'`. Use `useOwner()` to show times and units the owner's way.
- **Imports:** never Node modules or `server/` (`pnpm check` refuses them).

## 6. Tests (`test/`)
- **Synthetic data only:** never copy real data into fixtures.
- **Server:** `fakeContext({ now, owner, legacyRoot, usage, reply, db, mode, files, secrets, blobs, loopback })` from `@widgetbutler/sdk/testing`. Run actions and jobs directly, and parse their output with the contract. For tables, pass `db: testDb(plugin.migrations)` from `@widgetbutler/sdk/testing/db`. `files` is the fake export folder (`"Name/x.csv"` → bytes) that `ctx.exports` reads and writes. `secrets` (by short name) and `blobs` (by id) are maps the fakes read and write. `loopback` plays the OAuth provider: it gets the sign-in URL and returns the callback's query.
- **Widget:** `// @vitest-environment jsdom`, plus `MockCore` (`handle`, `emit`, `owner`, `disconnect`) inside a `CoreProvider`. Pin the clock with `vi.useFakeTimers({ toFake: ['Date'] })` when the widget shows times.
- **Files and logs:** use temporary folders, like `plugins/usage/test/limits.test.ts` does.

## 7. Porting a v0.1 widget
1. Match v0.1 exactly first, improve later:
   - the same sources, rounding and wording;
   - note any deliberate difference in the plugin's README;
   - mind PowerShell's quirks, such as halves rounding to even and `[math]::Max(0, …)` picking the integer overload.
2. Declare it in the manifest: `replaces: { widget: '<v0.1 key>', actions: ['<hub action>', …] }`. The plugin then starts in **shadow mode** (ADR-0012):
   - core refuses its `mutates` actions and its AI calls, and runs only its jobs without a `mode` or with `mode: 'shadow'`;
   - re-import v0.1's files read-only (from `ctx.legacyRoot`, or `ctx.legacyDocuments` for its Documents files) in a `mode: 'shadow'` job, and write nothing v0.1 owns;
   - put writes in `mutates` actions, and give the plugin an `<id>.export` job (`mode: 'write'`) that writes its data in v0.1's formats: it serves owners who set export folders, and `cli plugins export <id> <folder>` for a rollback.
3. Compare against the live widget. Many widgets have a `-test` switch that prints their values. Set the plugin's row in `docs/migration/status.md` to Shadow, with what matched.
4. Cut over later with `docs/migration/cutover-template.md`, not in the same PR. The switch is `cli plugins mode <id> write` and a shell restart; it also hides the v0.1 actions the plugin `replaces` and moves the assistant's area to core.

## 8. Check, try, ship
1. `pnpm check`. It runs the plugin checks (`scripts/check-plugins.ts`), the plugin lists, personal values, format, lint, types and tests.
2. `pnpm dev`, then open `http://127.0.0.1:5173/widget.html#/<id>`. Try the widget against a real dev core, and call actions with the bootstrap token if needed.
3. If the hub or app pages changed, also run `pnpm --filter @widgetbutler/app e2e`.
4. Write the plugin's `README.md`: what it shows, its actions, events and jobs, where its data comes from, and any differences from v0.1.
5. Open one PR for the plugin (branch, Conventional Commit title). Never commit to `main`.
