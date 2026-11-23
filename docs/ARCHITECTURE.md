# Silas Portals architecture (v2)

Silas Portals is one personal hub, running on an always-on Windows PC, with many portals. A portal is one area of the owner's life, such as the lights, the doorbell or meals: a plugin with its widgets, data and actions. The ways in are doors: the desktop console, the hub window and Telegram today, and later a phone, a web chat and MCP. [ADR-0018](adr/0018-the-product-is-silas-portals.md) named the product. Its "a portal is any way in" was narrowed on 2026-11-05 to the meaning above, and [ADR-0022](adr/0022-silas-one-assistant-many-doors.md) records that. The words are defined under "Terms" in `AGENTS.md`. Silas, the assistant, can read and act on everything the portals know: lights, doorbell, health data, meals, journal, weight. This document describes the platform, which replaced v0.1 (PowerShell widgets and a Node hub) widget by widget and has been the only system since M8 (2026-11-05). Why each choice was made is in [adr/](adr/README.md). How each piece moved over is in [migration/status.md](migration/status.md), and the v0.1 design is kept in [legacy/ARCHITECTURE-v0.1.md](legacy/ARCHITECTURE-v0.1.md); both are history.

## Big picture

```mermaid
flowchart LR
  subgraph Shell["apps/desktop (Tauri 2, Rust)"]
    Tray[Tray + hotkey]
    WM[Window manager]
  end
  subgraph UI["apps/ui (React, in WebView2)"]
    Scene[scene.html: the console]
    Hub[hub.html]
    W[widget.html#/plugin: a body]
  end
  subgraph Core["apps/core (Node 26, TypeScript, headless)"]
    API[HTTP /v1 + WS /v1/events]
    Plugins[plugins: actions, jobs, alerts]
    AI[AI service + caps ledger]
    Asst[Assistant + Telegram]
    DB[(SQLite)]
    Sec[Secrets]
  end
  Shell -- spawns, Job Object, stdin lifeline --> Core
  WM --> Scene & Hub & W
  Scene & Hub & W -- HTTP/WS, scoped token --> API
  API --> Plugins --> DB
  Plugins --> AI --> Claude[(Claude API)]
  Asst --> AI
  Asst <--> Telegram[(Telegram)]
  Plugins <--> Ext[(Hue, WHOOP, Ring...)]
```

- **Core** is the product. It's a headless TypeScript service that owns all behaviour and data. It never depends on the shell, so the same code can later run as a hosted backend.
- **Shell** is thin. It owns the tray, the hotkey, autostart, single-instance, the windows and core's lifetime. It contains no business logic.
- **UI** is one React app. It renders the console (`scene.html`), the hub, the prompt (the command bar, ADR-0049), the finding box and every portal's body (`widget.html#/<plugin>`: in the console's pane, on the stage, on the hub screen, in a slot or kept open), and talks only to core.

### One hub, many screens (ADR-0019)

Core runs on one always-on machine, the hub. It holds the one database, the one Silas and every job. Every device showing the UI is a screen. Screens on other devices have no core and no data, and load the UI from the hub. The hub's own windows load it from core too, through the shell's own protocol, so a UI change installs with core ([ADR-0027](adr/0027-the-shell-loads-its-ui-from-core.md)). Today those windows are the only screens. The rest of this picture is decided in [ADR-0019](adr/0019-one-hub-many-screens.md) and built in O7.

```mermaid
flowchart LR
  subgraph HubPC["The hub: one always-on PC"]
    Own["Its own windows and the cli"]
    Admin["Loopback listener: admin allowed"]
    Scr["Screens listener: loopback, no admin, serves the UI"]
    Core["Core: database, Silas, jobs"]
    Own --> Admin --> Core
    Scr --> Core
  end
  subgraph Net["Private network"]
    Mac["Mac app in remote mode"]
    Phone["Phone browser"]
    TS["tailscale serve: HTTPS"]
  end
  Mac & Phone -- "paired device token" --> TS --> Scr
```

- **Core stays on loopback.** Other devices come in over a private network (Tailscale), which serves HTTPS and passes requests to the screens listener only.
- **Admin stays on the hub.** The screens listener refuses admin tokens, so secrets, AI caps, tokens and pairing change only on the hub machine itself.
- **Two locks:** the private network, and a token per device from a pairing code. The hub can revoke any device.
- **When the hub is down,** screens show their last data as stale, turn buttons off and reconnect by themselves. Nothing is written offline.
- **The Mac** is a screen first; later a Mac can be the hub (#73).

## Repository layout

| Path                 | What                                                                                                                                                                                                                                                                                                           |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/core/`         | The core service: `http/`, `db/`, `secrets/`, `auth/`, `ai/`, `events/`, `jobs/`, `plugins/`, `assistant/`, `telegram/`, `alerts/`, `automations/`, `nudges/`, `masters/`, `proposals/`, `confirm/`, `catalog/`, `daily/`, `findings/`, `profile/`, `layout/`, `backup/`, `coach/`, `tools/`, `ops/`, `cli.ts` |
| `apps/desktop/`      | The Tauri 2 shell: `src-tauri/src/{main,config,legacy_home,core_proc,core_api,ui,windows,scene,layout,tray,shortcuts,bar,finding,activity,selftest,log}.rs`, `src-tauri/src/win/` (the subclass, monitors, the job object, probes), `src-tauri/fallback/`, `src-tauri/permissions/`, `src-tauri/capabilities/` |
| `apps/ui/`           | The Vite + React app with `scene.html` (the console), `hub.html`, `widget.html` (a portal's body), `bar.html` (the prompt) and `finding.html` (the finding box)                                                                                                                                                |
| `packages/sdk/`      | `definePlugin`, `defineAction`, `defineJob`, manifest and contract types. `sdk/react` holds the client and the hooks `useAction`, `useQuery`, `useEvent` and `useHost`                                                                                                                                         |
| `packages/ui/`       | Design tokens and components (below)                                                                                                                                                                                                                                                                           |
| `packages/tsconfig/` | Shared strict TypeScript configs                                                                                                                                                                                                                                                                               |
| `plugins/<id>/`      | One plugin: `manifest.ts`, `contract.ts`, `server/`, `ui/`, `migrations/`, `fixtures/`, `test/`                                                                                                                                                                                                                |
| `scripts/`           | `gen-plugins`, `new-plugin`, `check-plugins`, `check-personal`, `check-old-name`, `check-core-caller`, `lint`, `bundle-core`, `dev`, `dev-bot`, `dev-chat`, `dev-fixture`, `desktop`, `readme-shots`, and the guards behind the commit hooks (`guard-staged`, `guard-push`, `check-commit-msg`)                |
| `docs/`              | This file, ADRs, testing checklists, and the migration history and v0.1 design (`migration/`, `legacy/`)                                                                                                                                                                                                       |

## Core

**Process**

- Core binds `127.0.0.1` on a free port and writes `{port, pid, apiVersion}` atomically to `<data home>\core.json`.
- It exits when its stdin closes. The shell holds the other end, so core dies with the shell.
- Data home: `%LOCALAPPDATA%\SilasPortals`, or `SILAS_HOME` in dev and tests (ADR-0007, ADR-0018).

**API** (ADR-0005)

- Hono on `@hono/node-server`, versioned under `/v1`.
- Only `/v1/health` is open. Everything else needs a bearer token: tokens are stored hashed, looked up in a `Map` and carry scopes.
- Core accepts only the Host `127.0.0.1:<port>` and the app's own Origins.

**Actions**

- Every behaviour is an action, defined once with zod input and output schemas.
- An action is exposed as `POST /v1/actions/<plugin>.<name>`, as a Claude tool for the assistant, as a Telegram command where useful, and as a UI hook.

**Events**

- Typed topics on the `/v1/events` WebSocket. Core keeps the last value of each retained topic, in memory, so a widget gets the current state when it subscribes and never polls.

**Jobs**

- A croner scheduler that skips overlapping runs and catches up once after sleep.
- Jobs declare whether they need the network. Widgets show a stale badge when their data is old.

**Storage** (ADR-0003)

- SQLite through `node:sqlite` with Drizzle and per-owner SQL migrations.
- Plugin tables are prefixed `<plugin>_`.
- A backup runs before every migration and nightly. Times are stored in UTC, plus a `day` key in the owner's timezone.
- The database is the source of truth and, by default, the only copy (ADR-0013). Plugins export readable copies only to folders the owner sets.

**Secrets** (ADR-0004)

- An AES-256-GCM-encrypted table, with the master key in Windows Credential Manager.
- Token rotation happens in a transaction. The API never returns secret values.
- The owner stores keys and tokens with `cli secrets set <name>`, which reads the value from stdin and prints only the name.
- Plugins reach only their own secrets (`<id>.<name>`). They also get image blobs in the data home and one-time OAuth callbacks on ports their manifest declares (ADR-0016).

**AI** (ADR-0008)

- `@anthropic-ai/sdk` on the native Messages API, with task profiles (model, effort, max tokens) and prompt caching.
- Every call goes through the `Ledger`. Caps are reserved before the call and settled after it.
- The ledger is SQLite only (the `ai_usage` table). v0.1's `ai-usage.jsonl` comes in once, through a one-time import command.

**Silas, the doors and the portals** (ADR-0011, ADR-0022)

Silas is one part of core with many doors, and the portals stand around it. There is one assistant, one memory and one prompt, whichever door a message comes through.

```mermaid
flowchart LR
  subgraph Doors["Doors: how the owner reaches Silas"]
    TG["Telegram"]
    Try["Hub window"]
    Chat["Web chat (#101)"]
    MCP["MCP (#102)"]
  end
  subgraph Core["Core"]
    Silas["Silas: one brain, one memory"]
    Bus["Actions and events"]
  end
  subgraph Portals["Portals: areas of the owner's life"]
    P1["Lights"]
    P2["Doorbell"]
    P3["Meals"]
    P4["...and each new one"]
  end
  TG & Try & Chat --> Silas
  Silas -- "tools" --> Bus
  MCP -- "tools" --> Bus
  Bus <--> P1 & P2 & P3 & P4
```

- **Chat doors are adapters.** A door carries a conversation: text, photos and button presses in; text, buttons and photos out. Telegram and the hub window's "Try it" box exist today. Web chat comes with O7, and the shared door interface is built with it (#101).
- **MCP is a door of another kind** (#102, O3): the owner's Claude app does the thinking and calls the portals' tools directly, under the same tool switches and data classes.
- **Telegram stays the everyday door,** the hub's own web chat becomes the private door, and MCP the door for long chats. ADR-0022 holds the comparison and says which door may carry which class of data by default.
- **Portals reach each other through core,** not through Silas ([ADR-0026](adr/0026-portals-talk-through-core.md), see "Plugins"). Silas speaks for a portal through its portal master (#142).
- **A portal master is a charter, not an agent** ([ADR-0025](adr/0025-portal-masters.md)): data in the plugin's manifest in six parts (knows, wants, watches, nudges, may, learns) and two deterministic hooks, `dailyLine` and `met`. The plugin ships defaults that start off; the owner sets the values. Silas loads only the masters of the portals a message touches, in the cached system prompt, with each portal's day in the user turn. Core enforces `may` (auto, ask or never) whenever an action runs, and anything Silas learns waits for the owner's OK.

**Assistant and Telegram today** (ADR-0011)

- **The assistant** is part of core, not a plugin: a tool loop over every action that is a tool, with the owner's rules, tool switches and limits, chat memory in SQLite, and the exact prompt shown on the hub's Silas page.
- **Telegram:** core owns the one `getUpdates` poller. Plugins answer their own commands, and may claim exact plain messages before the assistant, without AI (ADR-0014). An unknown command gets a pointer to `/help`. Plugins declare alerts, which core sends with buttons that come back to the plugin, holding repeats back by key (ADR-0015).
- **A conversation keeps one plan open** (ADR-0050): a chat has at most one list of held changes waiting for the owner's Save. A plan turn adds to it, Silas takes items out with `assistant.planEdit` when the owner says so, and each change stores the list as a new question, so a press names exactly the list it was drawn from. The desktop prompt always plans first (ADR-0049). Telegram plans first for a message sent with `/hold`, for the second and later changes of one message (the first has run, and the list says so), and for every message while a plan waits; the list is one message with Save and Cancel, edited in place.
- **What Silas reads back** (ADR-0050): beside the touched portals' last seven days in each turn, the tool `assistant.days` answers every portal's daily line for a stretch of up to 92 days a call, from the daily summary and today's live lines, with no AI and never a portal's tables. A line goes to the model only when `mayGoToAi()` lets it (#112), and a portal that is off or refused is named as left out. A weekly report is one turn under the caps: nothing is scheduled or saved.

**Owner profile**

- Name, timezone, units, export folders, and an "about me" the AI may use.
- Nothing personal lives in code or prompts.

**Logs**

- pino JSON logs, rotated. They record ids, counts and durations, never message, journal or health text. Secrets are redacted.

## Plugins (ADR-0006)

A plugin is the product unit: the widget(s), data, integrations and assistant tools for one area, such as Hue or Weight. Plugins are workspace packages compiled in at build time through generated `plugins.gen.ts` files; turning one on or off is a setting. A plugin declares:

- **manifest:** id, name, version, `apiVersion`, widgets (entry component, default size, design family), connections, `listens` and `uses` (its permissions to other portals), settings schema;
- **contract:** zod schemas for actions, events and settings;
- **server:** actions, jobs, alerts, listeners, and its own tables (`ctx.db`, named `<id>_...`) and migrations;
- **ui:** React components rendered as the portal's body, in the console's pane, kept open beside it or on the hub screen;
- **tests:** with synthetic fixtures only.

**Portals talk through core** ([ADR-0026](adr/0026-portals-talk-through-core.md), built by #156 and #157). A portal reaches another only by name, never by importing its files or reading its tables:

- **Declared:** the manifest's `listens` names other portals' event topics, and `uses` their action names, exactly. `pnpm check` fails on a name no plugin has, or an import of another plugin.
- **Listening:** `definePlugin({ listeners })` runs code when a listed event arrives. `emit` only queues: each listener gets its events in order, one at a time, under its own time limit, at most once and in memory.
- **Calling:** `ctx.call(name, input)` refuses a name not in `uses`, and runs the target through `PluginHost.call()` with its own context and checks and the owner's switch. From a job or a listener it reaches only read actions. Otherwise a write runs when the target's `may` is `auto`, or `ask` in a chain the owner started with a click or a command, and is refused with `needs_ok` if not. Writes and refusals leave an audit row.
- **Safe:** every delivery and call carries a cause and goes one level deeper, so chains stop at depth 5 (`loop`). Listeners, and chains that began with the assistant, MCP or an automation, never reach AI (`no_ai`). Automations (#109) and Silas use the same paths.

**Automations** (#109, `apps/core/src/automations/`) are a trigger, conditions and actions (`AutomationSpec` in the SDK), run by core with no AI. Owner-made ones (`core.<slug>`) come from `/v1/automations`; a portal's defaults (`definePlugin({ automations })`) start off, keep the owner's switch and params when their spec changes, and stay, off and marked gone, when dropped. Event triggers arrive through the same delivery as listeners, one subscriber per topic; schedules, set times and sunrise or sunset come from the `core.automations` job every minute, and a time missed by more than two minutes is skipped. Calls go through `PluginHost.call()` with caller `automation`, so they are checked, audited and refused AI, and a write still needs the action's `may`. A missing or stale value, an unset param or no location means no run. Safety (#158): an event whose chain already passed through the automation, or a run 5 deep, stops with a `loop` row, and three in an hour switch it off (on its row) and raise `core.automationStopped`; each spec has a cooldown and a most-runs-an-hour, clamped at load, and all automations together run at most 30 actions a minute, with skips kept as counters on the row; the `automation_runs` log keeps ids, kinds, outcome codes and durations only, 30 days and 500 per automation; and a dry run explains what would fire now without calling anything.

`scripts/check-plugins.ts` verifies the wiring, and `pnpm new:plugin <id>` scaffolds a new plugin (the `create-plugin` skill).

## Shell and the console (ADR-0001, ADR-0010, ADR-0030, ADR-0039)

- **Core's lifetime:** the shell starts core with its data home, a fresh admin token and a stdin lifeline, inside a Job Object that kills core if the shell dies. If core exits, the shell restarts it with a growing backoff and reopens every window against the new core.
- **The desktop is the console** (ADR-0039; the design is [design/desktop-console.md](design/desktop-console.md)): one quiet instrument anchored bottom left of the gate monitor, 880 px wide: a status strip that is red only when something is overdue, up to twelve glance tiles in rows of three above it and, while open, a rail with a row per portal and a pane where one portal's body opens as a rectangle. It is the only look and the only mode: nothing drags, nothing is locked, and there is no style to choose. The shell computes every rectangle in pure functions (`layout.rs`) from the work area and core's layout (`GET /v1/layout/scene`: the portal order, the `slots` list and the `kept` list, ADR-0040); the pages only draw.
- **The scene's windows,** owned by the scene window, kept out of the taskbar, Alt+Tab and Task View (`WS_EX_TOOLWINDOW`) and at the bottom of the z-order by a Win32 subclass, because Tauri's own flags don't stick on Windows, and shown without taking the focus:
  - **The scene window** (label `scene`, `scene.html`): one, covering the gate monitor's work area, transparent, running no portal code. A transparent pixel never passes a click through, so it gets a window region of rectangles only: each tile, the console's panel (the strip alone while closed) and the stage while a body is on it.
  - **The focus window** (`w-<plugin>`, `widget.html#/<plugin>?view=focus&place=pane`): the one place a portal's code runs on the desktop, at most one at a time. It opens in the pane from the rail, a tile or the prompt; a body measured wider than the pane moves once to the stage on the hub screen; "Open the full page" moves it to the hub screen as the portal's page (`place=page`) and back. Another portal closes the open one first, and closing the console closes it.
  - **Kept bodies** (`place=kept`, ADR-0038): one window per portal in the scene part `kept` (at most six, in the portal order), at the body's own size up to 656 by 632 and never saved: a first row right of the console, bottom-aligned, 16 px apart, then rows above; one with no room is hidden, and the hub's Desktop page says so. They open with the scene, come back after a crash or a core restart, and a kept portal is never also in the pane.
  - **Slot windows** (`s-<slot>`, ADR-0032): a glance view with `shape: 'card'` is drawn in a window of its own under the portal's token, in its tile's place; every other glance view is drawn by the scene page.
  - **The prompt** (label `bar`, `bar.html`, ADR-0049): the command bar as a row at the console's foot, the console's full width and 44 px tall, with the strip, the body and the tiles 8 px above it. It opens with the scene's windows without taking the focus and is shown, hidden and closed with them. A result (the command list, a reply, the chat) never covers the strip, nor the rail while the console is open (#1004): closed, it opens over the tiles above the strip; open, in the pane beside the rail. The window's region is its row and the result, with the strip left between them. It is on top only while grown or while it has the keyboard. Only the owner's click in it, its hotkey or the strip's control gives it the focus; the hotkey again gives the focus back. A free line opens a chat with Silas that stays open above the row (ADR-0050): the thread, read from core, and the one open plan pinned at its foot.
  - **The scene's hub:** the hub's page in a window on the hub screen beside the console (ADR-0031): beside it when at least 960 by 600 is free, else above it, else over it. It closes when the owner leaves (Escape, `hub_leave`, a click elsewhere).
- **Hub window:** an ordinary window, not the scene's, opened from the tray or by launching the app again.
- **Renderer:** every window shares one WebView2 renderer process, which saves about a quarter of the memory; a crashed renderer reloads its windows. "Hidden" means really hidden, not transparent: a body refetches when shown again.
- **Tokens, per window kind,** each made by core for that window, kept in core's memory only and injected by an init script, never a URL or the HTML: the scene window `scene` (read-only); a body, wherever it is shown, `plugin:<id>`; the scene's hub and the hub window `admin`; the prompt `commands`, one token minted when the scene's windows open and revoked when they close or core goes (ADR-0049); the shell's activity thread `shell:activity`.
- **Window security:** each window kind has a capability file. A body may call `widget_fit` (its size), `widget_page` (the focus view's move) and `widget_keep` (keep open or let go, from the pane or a kept body only), each for its own window; a slot window `slot_expand`; the scene window its `scene_*` commands; the hub `hub_leave` (nothing in the plain hub window) and `hotkeys_changed`; the finding box `finding_save`; the prompt nothing, since it asks for room through its title. No page can give the prompt the focus: `scene_bar` is refused unless the scene window is the foreground window, which the owner's click gives it. What the prompt asks of Silas changes nothing by itself: every write of its turn waits in a plan for the owner's press (ADR-0049). The plan stays open across the chat's turns and changes by talking; the scope reads one thing, the desktop chat's own turns and plan, and presses only that chat's plan (ADR-0050). The CSP allows `connect-src` to core's loopback address only.
- **Hotkey:** Win+Shift+W hides and shows the scene's windows: the console and its tiles, the body in the pane or on the stage, the kept bodies.
- **PC activity (#510, ADR-0036):** a thread of its own (`activity.rs`, Win32 reads in `win/activity.rs`) reads the foreground app's executable name, the session lock and the seconds since the last input every 15 seconds, and sends the changes plus a sample a minute to `PUT /v1/activity/sample` under its own `shell:activity` token (scope `activity`, never the admin's). Core's answer `{ collect, titles }` stops every read while the PC activity portal is off or paused.
- **Falling back** (ADR-0039, decision 5): when the scene window can't be created, its page doesn't call `scene_ready` within 10 s twice in a row, or its renderer fails twice in a minute, the scene's windows close, the reason is logged, and the plain hub opens without taking the focus at `hub.html#/?desktop=<code>`, from which the hub draws one line: "The desktop couldn't start (<reason>). It tries again at the next start." Nothing else opens, and the scene tries again at the shell's next start. Core still answers `dock`, `compact` and each widget's `locked` and `positions` as fixed values, so a hub or shell built before ADR-0039 parses the answer.
- **Checks:** a self-test (`--selftest`) checks the window behaviour from Win32 and core's restart; [testing/desktop-checklist.md](testing/desktop-checklist.md) is the full checklist.

## Design system (`packages/ui`)

The look is tokens (`src/tokens.ts`, `styles/tokens.css`), so every body matches and theming is possible later. It's dark only for now. There are three families: a plugin picks `glass` or `panel` for its body, and the page that shows the body may override it (`WidgetFamilyOverride`): the widget page sets `console` for a body in the console's pane or kept open, so the desktop is one look without a plugin changing.

- **Glass** (every portal's body):
  - Card fill `rgb(22 22 26 / .87)`, radius 20, a 1px `#ffffff22` border and a soft drop shadow.
  - Inner cards radius 16.
  - Segoe UI Variable. iOS-style accents: green `#34C759`, orange `#FF9F0A`, red `#FF453A`, gold `#FFD27A`, blue `#8FB8FF`.
  - Pill toggles, white-fill sliders, 350 ms fade-in.
- **Panel** (data-dense dashboards, in the Grafana style; no body uses it since Weight and WHOOP moved to glass, #375 and #379):
  - Background `#111217`, panels `#181B1F` with `#2A2D35` borders, radius 3–6.
  - Text `#CCCCDC`, numbers in Cascadia Mono.
  - Series green `#73BF69`, yellow `#FADE2A`, blue `#5794F2`, orange `#FF9830`.
- **Console** (the desktop, and every body shown in it; [design/desktop-console.md](design/desktop-console.md) section 4):
  - Near-black surfaces (`rgb(13 13 17 / 0.94)`), hairline borders (white at 0.09), radius 10 for a window and 8 for a card, one soft shadow, no gradients.
  - Words in Segoe UI Variable; every number, time and id in Cascadia Mono.
  - Colour carries state only: red `#ff453a` is overdue or failing, amber `#ffb020` waits on the owner, gold `#ffd27a` is the one primary action, violet `#9d7bff` is selection, focus and the mark; ready is quiet.

Components (`src/index.ts`): `WidgetFrame` (a body's surface and header, with its family, page, keep and close contexts), `Card`, `Chip`, `Stat`, `Dial`, `Sparkline`, `ProgressBar`, `Toggle`, `Slider`, `Button`, `StaleBadge`; the glance views `Glance`, `GlanceLine`, `GlanceStill`, `GlanceGraph`, `GlanceDue`, `GlanceCard` and `SlotCardFrame`; the charts `BarChart`, `ComboChart`, `Heatmap` and `TimeSeries` with `Legend` and `RangePicker`; the glyphs (`OrbGlyph`, `KeepGlyph`); and the tokens, families and tones. The hub's gallery (`#/gallery`, in a dev build only) shows them all.

## Security and privacy model

- **Network:** everything is local. Core listens on loopback only, with Host/Origin checks and scoped tokens. One listener goes beyond loopback: the Echo portal's Matter bridge on the home network (UDP 5540 and mDNS on 5353, IPv6 only, only while that portal is on), which reaches nothing of core but its own events ([ADR-0034](adr/0034-the-echo-through-a-matter-bridge.md), [`security/echo-bridge.md`](security/echo-bridge.md)). Personal data leaves the machine only to Claude (for AI features) and Telegram (for the assistant). When other devices become screens (O7), they reach the hub only over a private network, with a token per paired device, on a listener that refuses admin tokens (ADR-0019). #103 reviews that path before it ships.
- **At rest:** the live database and the blobs are plain files on the hub's disk; only the secrets table is encrypted (ADR-0004). Disk encryption (BitLocker) is what protects a stolen PC, and the release gate checks it (`docs/testing/release-gate.md`). Backups are encrypted before they leave the disk (ADR-0021). Where the data lives is ADR-0029: encrypted at rest on the hub for v1 (nothing readable at rest, though the content is on the disk), an encrypted volume as the owner's option, a hosted SQLite-compatible database as a later path behind listed prerequisites, and never the live database in a synced folder.
- **Secrets:** they never touch disk unencrypted and never reach the UI or the logs.
- **Repository:** no personal data ever. Tests use synthetic fixtures, and hooks plus CI block `data/`, `secrets/`, `archive/` and secret-shaped strings.
- **Consent:** body photos and health data go to the AI only on the owner's own action, or for a check the owner switched on. Physique had a consent screen (M6); the owner removed it on 2026-11-19 as its only user (#756).
- **Plugin code:** AI-generated or third-party plugins will run sandboxed (iframe + postMessage + permission manifest) under a future ADR. Built-in plugins are trusted code.

## Migration (history, ADR-0002)

From M0 to M8, v0.1 ran beside the new platform and was replaced one piece at a time. It was retired at M8 (2026-11-05) and deleted from the repo; the tag `v0.1-final` keeps the last commit that had it, and [migration/status.md](migration/status.md) records how each piece moved.

- **Forward bridge:** core exposed each v0.1 hub action as `legacy.<name>`, and each port replaced those proxies with native actions.
- **Port order:** usage, weight, gratitude, hue, meal, whoop, physique, ring. The assistant and Telegram moved to core in M3 (ADR-0011).
- **Each port** followed [migration/cutover-template.md](migration/cutover-template.md): shadow mode with a parity check, then a cutover, with a rollback window.
- **Single-owner resources** were handed over at hard cutovers: the Telegram poller, the Ring and WHOOP rotating tokens, and finally Win+Shift+W at M8.
- **What M8 removed or changed**, once the owner waived the remaining rollback windows:
  - plugin modes: every plugin runs in write mode, and `replaces`, `ctx.mode()`, the importers, `cli plugins mode`, `cli plugins export` and `secrets export-legacy` are gone;
  - the forward bridge, the hand-off of Telegram commands and buttons to v0.1's hub, the poller interlock, and the legacy root (its environment variable, and `legacyRoot` and `legacyHub` in `config.json`);
  - secrets: `cli secrets set <name>` stores keys and tokens instead of copying them from v0.1;
  - Telegram: `/usage` became the usage plugin's command (the plugin and its command were retired on 2026-11-20); `/status`, `/restart`, `/show`, `/hide` and the widget-down alerts were dropped;
  - the AI ledger: SQLite only, and `cli ai import-ledger <file>...` brings v0.1's jsonl files in once (it skips `core:` lines and is safe to run again);
  - Claude's plan limits: `core\claude-statusline.mjs` (the statusline, or `--save [json]` for a scheduled task) writes `<data home>\claude-limits.json`, which plugins reach through `ctx.dataHome`;
  - the shell: its own autostart replaced v0.1's Startup shortcut, and it took back Win+Shift+W.

## Roadmap

**The aim:** Silas becomes a coach for focus, routines and habits. It talks first, uses the lights as cues, and learns the owner's patterns. Every change it suggests waits for the owner's OK. The portals talk to each other through core. The infrastructure comes first, built to grow, because new portals keep coming.

**How the plan is laid out (2026-11-22).** Three lanes, in this order. The order of the tables below is the build order.

- **Everyday** comes first: the portals and screens the owner uses most days, and the fixes and polish that use turns up. What counts is measured, not guessed: a read-only audit of the real home (the `silas-data-auditor` agent) counts the rows the owner caused in the last 14 days. On 2026-11-22 that was talking to Silas, Meals, Weight with its Red Light rule and To-do, with Physique's check-in once a week. A finding is built before any outcome. From use, it is an issue with the `bug` label and no milestone. From the real-model eval, it is an issue in the milestone "The Proving Ground · Silas on the real model". Four or more findings on one screen or portal become a small outcome of their own.
- **Advanced** runs beside it, up to three outcomes at a time: a new portal, or a new thing Silas can do. The first three rows with work a builder can take are the ones being built, each in its own run, and no two of them change the same portal. Separate runs at once cost about what the same runs cost one after another and land sooner; one run carrying two outcomes costs more, because its lead re-reads both on every turn. The next row starts when one of the three has its issues closed or waiting on the owner. An outcome's issues are written, or rewritten, when it becomes one of those rows, and not before.
- **Ideas** cost nothing to keep. An idea is a draft item on the Project titled `Idea: …` with one line; the owner adds one by saying it to any session. It is never scoped until the owner picks it, and the audit archives one that nobody touched for 60 days (the Project's archive keeps it). The later and parked outcomes are ideas that already have a milestone: nobody maintains their issues until one is picked.

A milestone holds 4 to 12 issues, and an issue is one builder's sitting: at most 8 boxes and 6,000 characters. Work found after an outcome's first build is a finding, not one more issue in that milestone. A milestone closes when its last issue closes and the owner has used it. A row's Status says the state in words, never a count: the pulse (`node .claude/skills/assayer/scripts/pulse.mjs`) has the numbers.

### Everyday

| Milestone                                 | Outcome                                                                                                                                                                                                                                                                                                                                                                                           | Status                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| O22 The desktop as a console              | The desktop is one quiet instrument: a status strip that says in red what is overdue, a rail with a row per portal, a portal's body in a rectangle with its numbers in a fixed-width face, and any body the owner always wants to see kept open (the owner's findings of 2026-11-18); since 2026-11-19 the desktop's only look, with one Off / Glance / Full list per portal (ADR-0039, ADR-0040) | In daily use since 2026-11-19; its findings are the open issues |
| O27 A prompt on the desktop               | A prompt row at the foot of the console, always there: the owner types a day in one go, Silas lists the entries it would make across the portals, and they are saved only on the owner's OK; slash commands run from the same row, and the console's tiles change the same way                                                                                                                    | Installed; its findings are the open issues                     |
| O21 Check-ins by message                  | The owner sends progress photos and a weigh-in by message and reads the scores there, Physique tells the weekly check-in, a candid photo and the random check apart, and once a week at a random time Physique asks for a photo and answers with what to do next                                                                                                                                  | Built except #682                                               |
| O19 Red Light: a rule per bulb            | The owner sees every bulb in Red Light's body, picks one and types its rule; each bulb has at most one rule, and the owner tells at a glance which bulb has which rule, its time and whether it is red now                                                                                                                                                                                        | Built except #740, half built in draft PR #877                  |
| O28 A shopping list at the cheapest store | A shopping list in the To-do portal, with the cheapest known store and price beside each thing from Deals and Amazon, a capped look-up for the rest and the Amazon ones sent to the basket; every dropdown dark with bright text                                                                                                                                                                  | Built 2026-11-22 in #1023, except #1024                         |
| O32 To-do plans the day and the week      | To-do shows today's list beside a Backlog of put-off tasks with one-press timers, the week day by day in its full page, unchecked tasks carried over by one calm step, and the owner's rooms, with a photo of a room turned into a list agreed with Silas                                                                                                                                         | Started                                                         |
| O35 Silas brain check-up and surgery      | Silas stays sharp as portals keep coming: a bounded tool load on every turn, outside text that can't steer a write, every everyday portal in the real-model eval, a database the doctor watches, and the copies AI builds left behind cleaned up                                                                                                                                                  | Planned                                                         |
| O2 A safe base                            | Encrypted backups with a restore drill, the hub comes back after a restart, one async door to the database, an empty-home boot test, where the data lives as an ADR                                                                                                                                                                                                                               | Built except #77, which waits on the owner's check              |
| O34 Silas fills the Amazon Fresh cart     | Silas puts what the owner accepted into the right Amazon cart (Fresh or the main one) in their own browser, reads it back at Amazon's prices and lists the carts when asked; with acting off it says how to turn it on and links to the right cart                                                                                                                                                | Being built: #1131 to #1137 in one batch                        |

### Advanced, up to three at a time

| Milestone                                         | Outcome                                                                                                                                                                                                                                                                                                                                                                        | Status                                                                         |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| O29 A conversation with Silas across every portal | The prompt opens a chat that stays open: the owner and Silas talk a day through, the list of what would be saved changes by talking and is saved with one press, Silas reads back across every portal's days and writes a weekly report on request, and Telegram talks the same way                                                                                            | Being built: #293 landed 2026-11-22; the chat issues are left                  |
| O31 An Amazon portal Silas can shop from          | The Amazon portal reads the owner's orders from their own signed-in browser through a Silas extension that only reads, instead of email; its body shows what is arriving, the orders and what they buy again at today's price; what the owner asks Silas to shop for becomes a cart they confirm before it opens on Amazon; and Deals says when something they buy got cheaper | In use 2026-11-22; acting (#1045 to #1049) planned, in its own sessions        |
| O30 People and birthdays                          | A People portal keeps the people in the owner's life: birthdays with a text on the day and a few days before, and notes on how the owner knows someone, so Silas finds a name from any word the owner remembers; the body shows who is next, and a contacts file brings the birthdays in                                                                                       | Built 2026-11-22 (#1005 to #1008); the owner's findings from first use are O33 |
| O33 People keeps a whole card for each person     | A person's card keeps their addresses, phones, emails and other details; notes are plain notes, and Silas finds gift ideas in them when asked and in the birthday text a few days ahead; the contacts file brings the details in; the portal leads with people, not birthdays                                                                                                  | Built 2026-11-22 (#1142)                                                       |
| O5 Silas the coach (v1.1)                         | A weekly brief (once a week, not daily: the owner's word of 2026-11-22; #147 waits on the owner's go), proposals for goals, nudges and memory, outside content treated as data; the nudges themselves are O14's                                                                                                                                                                | Started; #147 waits on the owner                                               |
| O6 Silas remembers and learns (v1.1)              | Long-term memory per portal that the owner can edit, recall, the timeline and catalog, learning from nudges, a weekly review                                                                                                                                                                                                                                                   | Started                                                                        |
| O20 The Workshop portal (v1.1)                    | The project's own staged builds and runs shown in a portal, and a call that waits on the owner answered with a button; installing a build is the session's own step since 2026-11-19, and a light for a run is the owner's to make by asking Silas                                                                                                                             | Started: the GitHub portal and its pane (#947, #948)                           |
| O25 A starter a friend can run (v1.1)             | A second, public repo filled by a one-way export from this tree: the platform, the `example` and `hue` portals, a licence, a getting-started page, a demo home and a first-portal tutorial; the owner's own portals, data and planning never leave                                                                                                                             | Planned                                                                        |
| O15 The Echo joins the hub (v1.1)                 | An Echo speaks the hub's sayings in a room and the owner's voice switches automations, through a Matter bridge on the home network with no cloud of the hub's own                                                                                                                                                                                                              | Started; waits on the owner's Echo (#492)                                      |

### Later and parked

| Milestone                              | Outcome                                                                                                | Status         |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------- |
| O7 Mac and every screen (later)        | The Mac and the phone as screens of the PC hub; later, a Mac can be the hub                            | Later, started |
| O8 Artistic themes (later)             | Themes as art direction: art layers, motion, type, per-portal art, living themes, a performance budget | Later, started |
| O9 Always-on Telegram (later)          | Texting Silas works while the hub is off                                                               | Later          |
| O10 Money in the hub (later)           | Money totals in a portal, in chat and on the timeline, without raw bank data                           | Later          |
| O11 Ready for a second person (parked) | Onboarding, export and delete, installer, a hosted option, third-party plugins                         | Parked         |

### Done

| Milestone                               | Outcome                                                                                                                                                                                                                                                                                                             | Status                                                                                             |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| M0 Foundations                          | Repo hygiene, ADRs, workspace, hooks, CI, v0.1 security hotfix, tag `v0.1.0`                                                                                                                                                                                                                                        | Done                                                                                               |
| M1 Core                                 | Core service: storage, secrets, auth, plugin SDK, events, jobs, AI service with the shared ledger, owner profile, forward bridge, bundle                                                                                                                                                                            | Done                                                                                               |
| M2 Shell + first plugin                 | Tauri shell, design system, UI app, layout, the `usage` plugin cut over, `create-plugin` skill                                                                                                                                                                                                                      | Done                                                                                               |
| M3 Assistant                            | Telegram and the tool loop move to core                                                                                                                                                                                                                                                                             | Done                                                                                               |
| M4                                      | Weight, Gratitude (Documents export)                                                                                                                                                                                                                                                                                | Done                                                                                               |
| M5                                      | Hue, Meal, alerts framework                                                                                                                                                                                                                                                                                         | Done                                                                                               |
| M6                                      | WHOOP, Physique                                                                                                                                                                                                                                                                                                     | Done                                                                                               |
| M7                                      | Ring (WebRTC live view)                                                                                                                                                                                                                                                                                             | Done                                                                                               |
| M8                                      | Retire v0.1. The finish line: everything runs on the new platform                                                                                                                                                                                                                                                   | Done 2026-11-05                                                                                    |
| O1 Decide the shape                     | The decisions the rest builds on, written as ADRs: one hub with many screens, data rules, backups, Silas with many doors, the terms                                                                                                                                                                                 | Done 2026-11-05                                                                                    |
| N1 Silas answers, every time            | The Telegram door holds: a poller that never gives up, replies that are retried, a build that knows its commit, one command to install it, no AI inside assistant tools, Haiku by default                                                                                                                           | Done 2026-11-06                                                                                    |
| N2 A new portal in a day                | A portal written in the morning is in use the same day: a core-only install with no Rust build, the Telegram door in dev, a scaffold Silas can use, a switch per portal, lean context                                                                                                                               | Done 2026-11-06                                                                                    |
| N3 Every portal is born connected       | The contract before more portals are built: a portal master, named events, a state and a daily line for each, and one question answered across three portals                                                                                                                                                        | Done 2026-11-06                                                                                    |
| N4 The door fits a phone                | Telegram from a phone: answers as they are written, photos and voice notes in, alerts with quiet hours, and Silas remembering what it sent                                                                                                                                                                          | Done 2026-11-06                                                                                    |
| N5 Ready for the testing week           | The owner makes, changes, switches and deletes rules and automations by talking to Silas, with a preview and a confirmation; Silas's own suggestions wait for an OK; the security basics hold; the two gates are written                                                                                            | Done 2026-11-22 (closed: testing is every day; #293 was built in O29)                              |
| N6 Widgets that fit the desktop         | The desktop reads at a glance: the nine widgets sit in their three clusters down the dock edge as one-line entries that grow on hover, and each body is brought in step with the approved look, one PR per portal                                                                                                   | Done 2026-11-19 (milestone closed)                                                                 |
| O4 Portals talk to each other           | Portals listen to each other's events and call each other's actions through core; automations run with no AI                                                                                                                                                                                                        | Done 2026-11-22 (milestone closed)                                                                 |
| O12 The desktop as one scene            | The desktop as one scene: a gate bottom left at the size the owner drew, a bounded belt of orbs with the rest of the portals in a collection through it, glance slots the owner picks, one focused portal at a time, the hub's pages beside the gate; a 10th and a 20th portal join the collection, not the desktop | Done 2026-11-19 (milestone closed)                                                                 |
| O16 The desktop as a board              | Every portal's full widget laid out on the desktop in grouped columns, bigger, each one hidden or shown from its orb; the gate and the orbs stay, the hub opens as a large window, and a command bar reaches every portal by typing                                                                                 | Dropped 2026-11-19: the console replaced the board (ADR-0039)                                      |
| O18 A bigger gate and a hub that scales | The gate is much bigger and more useful, the belt is arranged on a small copy of it, the hub is a grid of portals with a settings page each, and Red Light shows a score and its rules (the owner's findings of 2026-11-16)                                                                                         | Done 2026-11-19 (milestone closed)                                                                 |
| O13 Quit That, further (v1.1)           | Quit That tells the owner how long to wait, charts the trend and gives sourced reasons to wait                                                                                                                                                                                                                      | Done 2026-11-19 (milestone closed)                                                                 |
| O14 The red light (v1.1)                | A goal missed by its time turns a room's lights red and holds them red until it is done, then puts them back; a portal keeps the score: dodged, fixed and minutes in the red                                                                                                                                        | Done 2026-11-19 (milestone closed)                                                                 |
| O17 Silas's senses (v1.1)               | The hub knows whether the owner is home, where, what the PC is being used for and what the house's sensors and buttons report, as events every portal and automation can use, kept on the owner's machine                                                                                                           | Done 2026-11-19 (milestone closed)                                                                 |
| O23 Photos from the phone               | Every photo the owner sends the bot is kept in a Photos portal: a gallery to view and delete them, with a copy of each as a plain file in a folder the owner picks; a bare photo goes to Photos, a check-in photo to Physique by its words                                                                          | Done 2026-11-22 (in use; milestone closed)                                                         |
| O24 Meals as a list                     | The meal plan is one list of foods, ticked food by food, with meal folders the owner makes and may ignore; at a time the owner sets, a text says what is still unticked, and nothing on a complete day                                                                                                              | Done 2026-11-22 (in daily use; milestone closed)                                                   |
| O26 An ADHD to-do list                  | A to-do list built for an ADHD brain: areas in the owner's colours, one task at a time on a timer that rotates across today's few areas, a photo turned into tips and a short list, and patterns from what was done, through the widget and Silas                                                                   | Done 2026-11-22 (in use; milestone closed)                                                         |
| O3 AI on a budget                       | Caps become owner settings ($15 a month, no lifetime cap), spend by feature with a forecast, free paths first and a low-budget mode, MCP on the owner's Claude subscription                                                                                                                                         | Done 2026-11-22 (the caps are owner settings; the rest was closed as not needed; milestone closed) |

The work after M8 is kept as GitHub milestones, and their issues are the work list: <https://github.com/benburw3ll/silas-portals/milestones>.

The planning board is the Silas Portals Project: <https://github.com/users/benburw3ll/projects/1>. Each item has an Area, a Version and a Build order, which is the outcome's place in the tables above. These tables stay the source of the build order, and the Project is kept in step with it.

**Versions follow the milestone title,** and say which issues a run may take without being asked. No suffix is **v1**: any run takes it in build order. `(v1.1)` is an Advanced outcome waiting its turn: a run takes it only as its focus. `(later)` and `(parked)` are Later. An issue labelled `later` is v1.1 and doesn't hold its outcome open; `parked` is Later. There is no testing week: builds have been in daily use since 2026-11-16, and testing is that use, every day (the owner's word of 2026-11-22). An outcome is done when the owner has used it, not when its PRs merged. The two gates, for every build that goes into daily use and out to the v1 release, are in `docs/testing/release-gate.md`.

**Everyday, where it stands.** O22 (the console) and O27 (the prompt) are installed, and what use found in them is their open issues. O21 has #682 left, and O19 has #740, whose Red Light half waits in draft PR #877. O28 has its review's follow-ups (#1024). O2's last issue (#77, the hub comes back after a restart) waits on a check only the owner can run. O3 closed on 2026-11-22: its last three issues were written when the monthly cap was the tightest limit, and none is needed now.

**O22** is the owner's look at the tower door on 2026-11-18 and the direction approved from a mockup the same evening: the desktop as a console. It began as a third gate style beside `door` and `classic`: a status strip that is quiet when all is clear and says in red what is overdue and for how long, the glance slots as tiles above it, and, while open, a rail with a row per portal and a pane where one portal's body opens as a rectangle. The design system gains a `console` family (near-black surfaces, hairline borders, numbers in a fixed-width face, colour only for a state), which a body takes on when it is shown in the console. A body the owner always wants to see, such as Weight, can be kept open: it stays beside the console and comes back after a restart. Since 2026-11-19 the console is the desktop's only look and mode, with one list for what sits on it (ADR-0039, ADR-0040). The design is `docs/design/desktop-console.md`, the decisions are ADR-0038 to ADR-0040, and it runs after O21.

**O27** is the owner's direct request of 2026-11-21: the command bar, a window that opens on a hotkey and goes when it loses the focus, becomes a prompt that is always at the foot of the console. An ADR comes first (#973): the prompt stays a window of its own under a token with only the `commands` scope, a line after a slash is a command, any other line goes to Silas under the caps, and a turn from the prompt holds every write, whatever `may` says, until the owner has seen it. Then the row itself (#974), the plan (#975: one loose message about a day becomes a list of entries across the portals, built from the held calls, run with no AI on the owner's Save), its checklist under the prompt (#976), and the first change to the app itself, the console's tiles (#977). Everything the prompt changes is a declared action with a contract, which is how later rounds reach the layout and the look without the prompt ever writing or running code; how far that goes is the owner's call, kept as a draft on the Project. It runs after O26 and before the v1.1 board.

**O21** is the owner's direct request of 2026-11-18: the check-ins the owner relies on work from the phone with almost no steps. Progress photos sent by message join one check-in in Physique, and a button judges it and sends the scores back. A weigh-in is one short message with no AI. Physique tells three kinds of photo apart: the weekly check-in on the owner's check-in day, candid photos on other days, and the answer to the random check (#682). There is no reminder: the owner's own coach reminds, and a Red Light rule is the owner's to make (the owner's word of 2026-11-22). #681, nudges that start on chosen weekdays only, was filed for that reminder and is closed. And once a week, at a random moment inside hours the owner sets, Physique asks for a photo taken right then, judges appearance and grooming, and says what to do next, with last time's items marked done or not. The appearance check ships off and asks nothing until the owner switches it on. It runs after O19 and before the v1.1 outcomes.

**O19** is the owner's note on Red Light from 2026-11-17: a rule is for one bulb, not a room. Red Light's body lists every bulb the lights portal knows, the owner picks one and types its rule, and each row says which bulb, which goal, its time and whether it is red now; a bulb has at most one rule, and only a colour bulb takes one. A lock then holds and puts back just that bulb, without fighting a room lock on it, and old room rules keep working. Making a rule stays a proposal for the owner's OK. An amendment to ADR-0037 comes first; the lights portal and core are built beside each other against it, and Red Light's body follows them and the design. It is v1, after O18, because it comes from the owner's use of the v1 candidate.

**O28** is the owner's direct request of 2026-11-22: a shopping list as a section of the To-do portal, apart from the timed tasks and the rotation, that works with the Deals portal. The list comes first (#980). Then Deals answers, with no AI, what it already knows each thing costs and where: the last hunt's best offer, the owner's own receipts and the last Amazon price through `amazon.usual` (#982), and looks up the rest on the owner's press, item by item as ADR-0045's capped hunts, only as many as today's budget holds. The list then shows the cheapest place beside each thing, the stores with their subtotals, and sends the Amazon ones to the Amazon basket as the owner's own press (#983). Ticking a thing bought tells Deals, so it learns what the owner buys. The same run makes every dropdown in the hub, the console and the portal bodies dark with bright text (#981), which the owner found unreadable in the To-do body. It runs after O27 and before the v1.1 board.

**O32** is the owner's findings of 2026-11-22 on To-do, which they use most days: its body is a mess at a glance, and what they want is today's list, a Backlog of the things they keep putting off with a short timer one press away, the week day by day, and the rooms of their home. One model comes first (#1094, an ADR): a task can sit on a day or in the Backlog, unchecked tasks carry over by one calm step the run researches, and the rotation, today's lanes, the Stuck shelf and Park a week are folded into it rather than kept beside it. Then the pane shows today's list beside the Backlog, one day at a time (#1096), and the full page the whole week (#1098). Three small fixes from a test ride beside them (#1095: a one-line add, no silent copies, findings that can be answered). The rooms are set once from the owner's floor plan and kept in the data home, never in code (#1097), and a photo of a room becomes a list the owner works out with Silas, kept with the room (#1099). No calendar is connected. It runs after O28, To-do's last outcome, and before O2's last check.

**O35** is the owner's direct request of 2026-11-22: a check-up of Silas's brain and the database before more portals land. It found the brain sound but straining where it grows with each portal. When Silas is unsure which portals a message is about he gets every portal's tools at once (about 123 tools and 25k tokens, To-do alone 35), so an ADR picks how a turn stays bounded and the gate measures it (#1147), then the turns that send every portal are built to it (#1148). Text from outside the owner (Amazon pages, web hunts, quoted messages) can still steer a write, so #306 moved here from O5. The real-model eval gets the everyday portals and two outside-text scenarios (#1149). The database is small and tidy today, so the work is to watch it: the doctor reports its size and growth (#1150), and the plain copies from before sealed backups stop piling up (#1151). The rest is what AI-built code left behind: copied text and number functions (#1152), a second price table in Deals (#1153), a start function every feature edits (#1154), and a page that walks one message through Silas, with AGENTS.md cut back to its rules (#1155). Long-term memory stays O6's. It runs after O32 and before O2's last check, ahead of the Advanced outcomes.

**Advanced, in order.** O29, O31's acting part and O33 are the three being built, each in its own sessions. O33 is the People portal's second round: the owner's findings after first using O30 (2026-11-23), that it is a People portal and not a birthday list, with notes that stay plain, gift ideas Silas finds in them, and a person's addresses, phones and emails. After them come the `(v1.1)` outcomes, in this order because talking to Silas is what the owner does most: O5 and O6 (the weekly brief and Silas's memory), O20, O25, and O15, which waits on the owner's Echo. Telegram stays the phone's door (the owner's word of 2026-11-22): a web app for the phone is one of O7's later ideas, and nothing about it is decided. O5 lost its Today portal on 2026-11-22: To-do took the things and the timers (O26), and what was left were a calendar and light cues the owner had not asked for. The later outcomes (O7 to O10) touch the screens, the look and the phone's reach while the hub is off; O11 stays parked until someone else wants to run it.

**O29** is the owner's direct request of 2026-11-22, the second round of the prompt: one message and one reply becomes a conversation. An ADR comes first (#998): a chat keeps one plan open that later turns add to and take from, what Silas recommends is said and joins the list only on the owner's yes, the chat's window may read its own turns and nothing else, and Telegram plans first only when a message makes two or more changes or is sent with `/hold` (the roadmap first named it `/plan`, which is the Meals portal's command). Then the open plan in core (#999), the chat that stays open above the prompt (#1001), Silas reading each portal's daily lines over a stretch of days through one tool and writing a weekly report on request (#1000), and the same way of talking in Telegram (#1002). Reading back uses the daily summary as it is; the numbers and trends stay O6's (the timeline, the catalog and the stats module). The owner's answer to how far the prompt goes is on the Project: far, one declared action at a time, with a card Silas makes from data next. Since 2026-11-22 it also holds #293 from N5, built that day: an automation made, changed and removed by asking Silas, on the owner's OK. It is the first of the Advanced outcomes being built.

**O31** is the owner's direct request of 2026-11-22: the Amazon portal redone without the mailbox. Amazon took the product names, quantities and prices out of its order emails on 2026-07-08, so the Gmail reader (ADR-0047) never added an order line, and the export takes days. An ADR comes first (#1014): the orders come from Amazon's own order pages, fetched by the owner's own signed-in browser through a Silas extension that only fetches, the portal parses and keeps the same narrow facts, core never holds an Amazon session, and the cart stays a link the owner opens (ADR-0044's points 2 to 5 stand). Then the one narrow way a portal gets a signed-in page (#1015: `ctx.browser`, hosts a manifest declares and the owner allows, native messaging and no listening port, GET only, a person's pace), the Gmail connection taken out (#1016), and the orders and deliveries read from the browser (#1017). The body is rebuilt around what the owner looks for (#1018): what is arriving, the cart, what they buy again, the orders with pictures. What the owner asks Silas to shop for becomes a cart they confirm in the body or by message before it opens on Amazon (#1019), with a search of the store only for a thing they never bought. Last, the price of what they buy again is read once a day from Amazon's own Buy Again page, and Deals says when it fell and measures a hunt against today's price (#1020). The orders list arrives from a fetch as empty placeholders that Amazon's own scripts fill in, so it is read after the browser drew it, in a background tab of the extension's own, only once the owner turns that on for the store's site (ADR-0052); an order's details page still arrives whole by a plain fetch. The shopping part builds on O28's list (#980, #982), so it ran after O28. Its acting part (#1045 to #1049) is the next Advanced outcome after O29, in its own sessions.

**O30** is the owner's direct request of 2026-11-22: a People portal for the people in the owner's life, birthdays first. The portal comes first (#1005): a person is a name, an optional nickname, a circle the owner makes, how the owner knows them, an optional birthday whose year may be unknown, and dated notes, some marked as gift ideas; no phone numbers, addresses or photos. Silas and `/people` find a person by any word the owner remembers, through one matcher shared with the body, and the portal makes no AI call of its own. Then the birthday text (#1006), a nudge of the portal master whose text the portal writes at send time, as the meal reminder's is: on the day and a set number of days before, silent on a day with none, shipped off. Then the body (#1007): who is next, everyone by circle, A to Z or by when they were met, a person's card, and a glance line, a due view with no clock time (so the strip never counts down to a birthday) and a card. Last, birthdays from a contacts file (#1008), read in the body so only names and birthdays reach core. It ships no named event, job or table for automations: the birthday text is all the owner asked for. It runs after O31's acting part.

**O20** is the Workshop portal, after the owner's two priorities and before the coach: the project's own staged builds, waiting calls and runs become a portal. A call that waits on the owner arrives as a question with buttons, one at a time, and the answer is written on the board. Two parts went on 2026-11-22: the install press (#663), because a session installs a staged build itself since the owner's standing OK of 2026-11-19, and the four shipped light automations (#665), because a light for a run is the owner's to make by asking Silas from the portal's run events. Its first issue is an ADR, because a press that starts an install is a security path and an updater stays under "Not now": nothing is downloaded and nothing installs without the owner's press.

**O25** is the owner's decision of 2026-11-20, the day the repo went private: what is worth showing becomes a second, public repo, a starter a friend can clone and run. It is never shared history: a one-way export (`scripts/export-starter.ts`) copies an allow-list of paths, rebuilds the plugin lists for the portals that ship (`example`, `hue`), swaps in the starter's own README and AGENTS.md, and refuses to finish when a word that must never leave is in the output; the owner pushes the result as one commit per release. The licence comes first (#170, moved here from O11: MIT for the starter, this repo as it is), then the export, a getting-started page, a demo home with lights that work without a bridge, a first-portal tutorial over the scaffold and the create-plugin skill, and the starter's README, AGENTS.md and CI. The owner's own portals, their prompts, the data home, the planning and the story stay here. It runs after O20: it exports the platform as it stands and depends on nothing the coach adds.

**O15** connects the Echo, the owner's second priority: a Matter bridge the hub exposes on the home network, with switches a voice can turn on (events for automations) and sayings the hub triggers (spoken by a routine the owner makes once). Its first issue is an ADR with a spike, because the bridge is the hub's first listener outside loopback and because the spoken path rests on a point only the owner's own Echo can prove.

The paragraphs of the closed outcomes (the lane N1 to N6, O12 to O18, O23, O24, O26) are in `docs/roadmap-history.md`.
