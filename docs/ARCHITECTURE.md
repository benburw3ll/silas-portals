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
  - **The prompt** (label `bar`, `bar.html`, ADR-0049): the command bar as a row at the console's foot, the console's full width and 44 px tall, with the strip, the body and the tiles 8 px above it. It opens with the scene's windows without taking the focus and is shown, hidden and closed with them. A result (the command list, a reply, a plan) grows it upward to at most 480 px, and it is on top only while grown or while it has the keyboard. Only the owner's click in it, its hotkey or the strip's control gives it the focus; the hotkey again gives the focus back.
  - **The scene's hub:** the hub's page in a window on the hub screen beside the console (ADR-0031): beside it when at least 960 by 600 is free, else above it, else over it. It closes when the owner leaves (Escape, `hub_leave`, a click elsewhere).
- **Hub window:** an ordinary window, not the scene's, opened from the tray or by launching the app again.
- **Renderer:** every window shares one WebView2 renderer process, which saves about a quarter of the memory; a crashed renderer reloads its windows. "Hidden" means really hidden, not transparent: a body refetches when shown again.
- **Tokens, per window kind,** each made by core for that window, kept in core's memory only and injected by an init script, never a URL or the HTML: the scene window `scene` (read-only); a body, wherever it is shown, `plugin:<id>`; the scene's hub and the hub window `admin`; the prompt `commands`, one token minted when the scene's windows open and revoked when they close or core goes (ADR-0049); the shell's activity thread `shell:activity`.
- **Window security:** each window kind has a capability file. A body may call `widget_fit` (its size), `widget_page` (the focus view's move) and `widget_keep` (keep open or let go, from the pane or a kept body only), each for its own window; a slot window `slot_expand`; the scene window its `scene_*` commands; the hub `hub_leave` (nothing in the plain hub window) and `hotkeys_changed`; the finding box `finding_save`; the prompt nothing, since it asks for room through its title. No page can give the prompt the focus: `scene_bar` is refused unless the scene window is the foreground window, which the owner's click gives it. What the prompt asks of Silas changes nothing by itself: every write of its turn waits in a plan for the owner's press (ADR-0049). The CSP allows `connect-src` to core's loopback address only.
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

| Milestone                                         | Outcome                                                                                                                                                                                                                                                                                                                                                                                           | Status                                                                   |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| M0 Foundations                                    | Repo hygiene, ADRs, workspace, hooks, CI, v0.1 security hotfix, tag `v0.1.0`                                                                                                                                                                                                                                                                                                                      | Done                                                                     |
| M1 Core                                           | Core service: storage, secrets, auth, plugin SDK, events, jobs, AI service with the shared ledger, owner profile, forward bridge, bundle                                                                                                                                                                                                                                                          | Done                                                                     |
| M2 Shell + first plugin                           | Tauri shell, design system, UI app, layout, the `usage` plugin cut over, `create-plugin` skill                                                                                                                                                                                                                                                                                                    | Done                                                                     |
| M3 Assistant                                      | Telegram and the tool loop move to core                                                                                                                                                                                                                                                                                                                                                           | Done                                                                     |
| M4                                                | Weight, Gratitude (Documents export)                                                                                                                                                                                                                                                                                                                                                              | Done                                                                     |
| M5                                                | Hue, Meal, alerts framework                                                                                                                                                                                                                                                                                                                                                                       | Done                                                                     |
| M6                                                | WHOOP, Physique                                                                                                                                                                                                                                                                                                                                                                                   | Done                                                                     |
| M7                                                | Ring (WebRTC live view)                                                                                                                                                                                                                                                                                                                                                                           | Done                                                                     |
| M8                                                | Retire v0.1. The finish line: everything runs on the new platform                                                                                                                                                                                                                                                                                                                                 | Done 2026-11-05                                                          |
| O1 Decide the shape                               | The decisions the rest builds on, written as ADRs: one hub with many screens, data rules, backups, Silas with many doors, the terms                                                                                                                                                                                                                                                               | Done 2026-11-05                                                          |
| N1 Silas answers, every time                      | The Telegram door holds: a poller that never gives up, replies that are retried, a build that knows its commit, one command to install it, no AI inside assistant tools, Haiku by default                                                                                                                                                                                                         | Done 2026-11-06                                                          |
| N2 A new portal in a day                          | A portal written in the morning is in use the same day: a core-only install with no Rust build, the Telegram door in dev, a scaffold Silas can use, a switch per portal, lean context                                                                                                                                                                                                             | Done 2026-11-06                                                          |
| N3 Every portal is born connected                 | The contract before more portals are built: a portal master, named events, a state and a daily line for each, and one question answered across three portals                                                                                                                                                                                                                                      | Done 2026-11-06                                                          |
| N4 The door fits a phone                          | Telegram from a phone: answers as they are written, photos and voice notes in, alerts with quiet hours, and Silas remembering what it sent                                                                                                                                                                                                                                                        | Done 2026-11-06                                                          |
| N5 Ready for the testing week                     | The owner makes, changes, switches and deletes rules and automations by talking to Silas, with a preview and a confirmation; Silas's own suggestions wait for an OK; the security basics hold; the two gates are written                                                                                                                                                                          | Started                                                                  |
| N6 Widgets that fit the desktop                   | The desktop reads at a glance: the nine widgets sit in their three clusters down the dock edge as one-line entries that grow on hover, and each body is brought in step with the approved look, one PR per portal                                                                                                                                                                                 | Done 2026-11-19 (milestone closed)                                       |
| O2 A safe base                                    | Encrypted backups with a restore drill, the hub comes back after a restart, one async door to the database, an empty-home boot test, where the data lives as an ADR                                                                                                                                                                                                                               | Started, beside the lane                                                 |
| O3 AI on a budget                                 | Caps become owner settings ($15 a month, no lifetime cap), spend by feature with a forecast, free paths first and a low-budget mode, MCP on the owner's Claude subscription                                                                                                                                                                                                                       | Started; #137, #141 and #102 wait on the owner's word (since 2026-11-06) |
| O4 Portals talk to each other                     | Portals listen to each other's events and call each other's actions through core; automations run with no AI                                                                                                                                                                                                                                                                                      | Started                                                                  |
| O12 The desktop as one scene                      | The desktop as one scene: a gate bottom left at the size the owner drew, a bounded belt of orbs with the rest of the portals in a collection through it, glance slots the owner picks, one focused portal at a time, the hub's pages beside the gate; a 10th and a 20th portal join the collection, not the desktop                                                                               | Done 2026-11-19 (milestone closed)                                       |
| O16 The desktop as a board                        | Every portal's full widget laid out on the desktop in grouped columns, bigger, each one hidden or shown from its orb; the gate and the orbs stay, the hub opens as a large window, and a command bar reaches every portal by typing                                                                                                                                                               | Dropped 2026-11-19: the console replaced the board (ADR-0039)            |
| O18 A bigger gate and a hub that scales           | The gate is much bigger and more useful, the belt is arranged on a small copy of it, the hub is a grid of portals with a settings page each, and Red Light shows a score and its rules (the owner's findings of 2026-11-16)                                                                                                                                                                       | Done 2026-11-19 (milestone closed)                                       |
| O19 Red Light: a rule per bulb                    | The owner sees every bulb in Red Light's body, picks one and types its rule; each bulb has at most one rule, and the owner tells at a glance which bulb has which rule, its time and whether it is red now                                                                                                                                                                                        | Started                                                                  |
| O21 Check-ins by message                          | The owner sends progress photos and a weigh-in by message and reads the scores there, the weekly check-in day has a reminder, and once a week at a random time Physique asks for a photo and answers with what to do next                                                                                                                                                                         | Started                                                                  |
| O22 The desktop as a console                      | The desktop is one quiet instrument: a status strip that says in red what is overdue, a rail with a row per portal, a portal's body in a rectangle with its numbers in a fixed-width face, and any body the owner always wants to see kept open (the owner's findings of 2026-11-18); since 2026-11-19 the desktop's only look, with one Off / Glance / Full list per portal (ADR-0039, ADR-0040) | Started; installed 2026-11-19 (build 4c7b5bf), its findings open as bugs |
| O23 Photos from the phone                         | Every photo the owner sends the bot is kept in a Photos portal: a gallery to view and delete them, with a copy of each as a plain file in a folder the owner picks; a bare photo goes to Photos, a check-in photo to Physique by its words                                                                                                                                                        | Built 2026-11-19, waits for use                                          |
| O24 Meals as a list                               | The meal plan is one list of foods, ticked food by food, with meal folders the owner makes and may ignore; at a time the owner sets, a text says what is still unticked, and nothing on a complete day                                                                                                                                                                                            | Built 2026-11-20, waits for use                                          |
| O26 An ADHD to-do list                            | A to-do list built for an ADHD brain: areas in the owner's colours, one task at a time on a timer that rotates across today's few areas, a photo turned into tips and a short list, and patterns from what was done, through the widget and Silas                                                                                                                                                 | Built 2026-11-20, waits for use                                          |
| O27 A prompt on the desktop                       | A prompt row at the foot of the console, always there: the owner types a day in one go, Silas lists the entries it would make across the portals, and they are saved only on the owner's OK; slash commands run from the same row, and the console's tiles change the same way                                                                                                                    | Planned                                                                  |
| O28 A shopping list at the cheapest store         | A shopping list in the To-do portal, with the cheapest known store and price beside each thing from Deals and Amazon, a capped look-up for the rest and the Amazon ones sent to the basket; every dropdown dark with bright text                                                                                                                                                                  | Planned                                                                  |
| O29 A conversation with Silas across every portal | The prompt opens a chat that stays open: the owner and Silas talk a day through, the list of what would be saved changes by talking and is saved with one press, Silas reads back across every portal's days and writes a weekly report on request, and Telegram talks the same way                                                                                                               | Planned                                                                  |
| O13 Quit That, further (v1.1)                     | Quit That tells the owner how long to wait, charts the trend and gives sourced reasons to wait                                                                                                                                                                                                                                                                                                    | Done 2026-11-19 (milestone closed)                                       |
| O14 The red light (v1.1)                          | A goal missed by its time turns a room's lights red and holds them red until it is done, then puts them back; a portal keeps the score: dodged, fixed and minutes in the red                                                                                                                                                                                                                      | Done 2026-11-19 (milestone closed)                                       |
| O15 The Echo joins the hub (v1.1)                 | An Echo speaks the hub's sayings in a room and the owner's voice switches automations, through a Matter bridge on the home network with no cloud of the hub's own                                                                                                                                                                                                                                 | Started                                                                  |
| O20 The Workshop portal (v1.1)                    | A staged build installs on one press from a message, a call that waits on the owner is answered with a button, and a light shows what a run of work came to                                                                                                                                                                                                                                       | Started: the GitHub portal and its pane (#947, #948)                     |
| O25 A starter a friend can run (v1.1)             | A second, public repo filled by a one-way export from this tree: the platform, the `example` and `hue` portals, a licence, a getting-started page, a demo home and a first-portal tutorial; the owner's own portals, data and planning never leave                                                                                                                                                | Planned                                                                  |
| O5 Silas the coach (v1.1)                         | A morning brief and an evening wrap-up, proposals for goals, nudges and memory, outside content treated as data, a Today portal (later); the nudges themselves are O14's                                                                                                                                                                                                                          | Started                                                                  |
| O17 Silas's senses (v1.1)                         | The hub knows whether the owner is home, where, what the PC is being used for and what the house's sensors and buttons report, as events every portal and automation can use, kept on the owner's machine                                                                                                                                                                                         | Done 2026-11-19 (milestone closed)                                       |
| O6 Silas remembers and learns (v1.1)              | Long-term memory per portal that the owner can edit, recall, the timeline and catalog, learning from nudges, a weekly review                                                                                                                                                                                                                                                                      | Started                                                                  |
| O7 Mac and every screen (later)                   | The Mac and the phone as screens of the PC hub; later, a Mac can be the hub                                                                                                                                                                                                                                                                                                                       | Later, started                                                           |
| O8 Artistic themes (later)                        | Themes as art direction: art layers, motion, type, per-portal art, living themes, a performance budget                                                                                                                                                                                                                                                                                            | Later, started                                                           |
| O9 Always-on Telegram (later)                     | Texting Silas works while the hub is off                                                                                                                                                                                                                                                                                                                                                          | Later                                                                    |
| O10 Money in the hub (later)                      | Money totals in a portal, in chat and on the timeline, without raw bank data                                                                                                                                                                                                                                                                                                                      | Later                                                                    |
| O11 Ready for a second person (parked)            | Onboarding, export and delete, installer, a hosted option, third-party plugins                                                                                                                                                                                                                                                                                                                    | Parked                                                                   |

The work after M8 is kept as GitHub milestones, and their issues are the work list: <https://github.com/benburw3ll/silas-portals/milestones>.

The planning board is the Silas Portals Project: <https://github.com/users/benburw3ll/projects/1>. Each item has an Area, a Version and a Build order, which is the outcome's place in the table above. This table stays the source of the build order, and the Project is kept in step with it.

**Versions follow the milestone title.** No suffix is **v1**: the candidate the owner tests for about a week, and what that week turns up (N1–N6, O1–O4, O18, O19, O21, O22, O23). `(v1.1)` is the next board, which starts after the testing week (O13, O14, O15, O20, O25, O5, O17, O6). `(later)` and `(parked)` are Later. An issue labelled `later` is v1.1 and doesn't hold its outcome open; `parked` is Later. An outcome is done when the owner has used it, not when its PRs merged. The two gates, into the testing week and out to the release, are in `docs/testing/release-gate.md`.

**The lane N1 → N2 → N3 → N4 → N5 → N6 comes first.** It was pulled ahead of the remaining outcomes on 2026-11-05, because the owner leans on Telegram every day and keeps adding portals. N1 to N4 and N6 are closed; N5's last two issues (#292, #293: automations shown, switched, drafted and deleted by asking Silas) are what the testing week still needs:

- **N1** makes Silas answer every time. It took #138 and #139 from O3.
- **N2** shortens the path from a written portal to an installed one. It took #140 from O3 and #86 from O5.
- **N3** settles the contract every portal ships with, before many more are built. It took #142, #143, #144 and #108 from O5, and #155 from O4.
- **N4** makes the door comfortable from a phone. It ran beside N3, because it touches the Telegram door, not the SDK. Its voice-on-hub issues are `later`.
- **N5** puts the owner in control from the phone: rules and automations made, changed, switched and deleted by talking to Silas, each with a preview and a confirmation, built from what the portals declare; the proposals inbox for what Silas suggests on its own (#148, moved here from O5); the security items a review of 2026-11-07 found; and the two gates. The dock and the compact widgets it also carried (#294, #295) were removed with the widget windows on 2026-11-19 (ADR-0039).
- **N6** makes the desktop read at a glance. It came from the testing week's first finding (2026-11-07): nine full-size widgets cover a monitor. The dock and the clusters are built (#294); the compact line (#295, in N5) and one PR per portal that brings its body in step with `docs/design/v1-screens.md` finish it. The mockup is the direction, not a pixel target. All of it merged on 2026-11-08 and waits for the owner's use. The dock and the compact line went on 2026-11-19 with `windows` mode (ADR-0039); the nine bodies live on in the console.

O2 runs beside the lane: its restore is what makes a rollback fully safe, and #77 waits for the owner's reboot check. O3's remaining pieces (#137, #141, #102) have waited on the owner's word since 2026-11-06; the candidate has been in daily use since 2026-11-16. O4 is built; the hub's Automations page and `/automations` (#159) moved to N5, which builds the conversational path on O4's API. v1.1 is O15 (waits on the owner's Echo) and O20, then O5 → O6, the coach's brain; O13, O14 and O17 are closed. O7 and O8 come after that: they touch the screens and the look, and make Silas no better a coach. Then O9 and O10. O11 stays parked until someone else wants to run it. The old M9 (productize to sell) is not planned; it would follow O11.

**O12** makes the desktop one scene (2026-11-08, from the owner's drawings; `docs/design/desktop-scene.md`). N6's column of widgets was the smallest fix for the testing week; the owner's direction is a gate anchored bottom left at the size the owner drew (about two fifths of the screen), a bounded belt of portal orbs with the rest in a collection through the gate, a few glance slots the owner fills, one focused portal at a time, and the hub's pages through the gate (on a screen of their own beside it since 2026-11-14, ADR-0031). It reuses N6's nine bodies and the hub's pages whole. It is v1, after O4 (the owner's call, 2026-11-08): the testing week starts on N6's desktop, its first two issues (the owner's pick of the entry model, #385, then an ADR on the windows and tokens that supersedes or narrows ADR-0010, #386) run beside the week, and the build follows them; the v1 release waits for the owner to have used the scene (`docs/testing/release-gate.md`, gate 2). Its art ships as the default look and declares the art slots O8's themes will fill, so it does not wait for O8. The scene, its art and the art slots were removed on 2026-11-19 (ADR-0039); O8's themes skin the console instead.

**O13** takes Quit That further (2026-11-09, the owner's direct request). The check-in says how long to wait to stay on the downward trend, a habit can log an optional amount, the widget charts 30 and 90 days with a trend to the goal and the time of day, and the reasons to wait come from an evidence library the owner reviews item by item before anything is used. Everything at check-in time is deterministic and costs no AI; the research runs outside the app, in a Claude session with web search, and arrives as a proposal file for the owner's review. The pieces run one after another (pacing, amount, evidence, easing, inspiration) because they share the contract, the Telegram side and the check-in; the graphs run beside them in their own file. It is v1.1 and does not hold the v1 release.

**O16** puts the widgets back in view (2026-11-16, from the owner's use of the scene). The hub's pages inside the gate were too small to work in, the glance slots earned nothing, and the owner remembered to use the portals more when every widget was laid out at once. A third layout mode, `board`, shows every portal's full widget in grouped columns the shell computes, bigger, each one hidden from its own close control and shown again from its orb. The gate, the orbs and the art stay, the hub opens as a large window, and a command bar and a way to save a finding come with it; `windows` and `scene` stay as they are. It is v1, after O12, because it is what the testing of the scene turned up. Its first issue is the ADR that supersedes ADR-0030's decisions on slots, focus and the in-gate hub for the new mode. Closed on 2026-11-19: the console replaced the board, and nothing of it was built (ADR-0039).

**O18** is what an evening on the newest build turned up (2026-11-16, ten findings). The gate was a small picture with two small buttons, so it becomes much bigger and shows something live inside, with the orbs on a track and name plates that belong to it; the old gate stayed one setting away until ADR-0039 removed it (2026-11-19), and its size is a control in the hub. The belt is then arranged on a small copy of that gate instead of with Up, Down and Unequip. The hub's menu is rebuilt for its large screen: portals as a grid of tiles, on or off, each with one page that gathers its switches, goals, nudges, automations and slot views. Red Light drops its puzzle for a timer and score panels, and the owner makes and manages its rules from its own body (an ADR says how). The board it was to precede was dropped (ADR-0039).

**O19** is the owner's note on Red Light from 2026-11-17: a rule is for one bulb, not a room. Red Light's body lists every bulb the lights portal knows, the owner picks one and types its rule, and each row says which bulb, which goal, its time and whether it is red now; a bulb has at most one rule, and only a colour bulb takes one. A lock then holds and puts back just that bulb, without fighting a room lock on it, and old room rules keep working. Making a rule stays a proposal for the owner's OK. An amendment to ADR-0037 comes first; the lights portal and core are built beside each other against it, and Red Light's body follows them and the design. It is v1, after O18, because it comes from the owner's use of the v1 candidate.

**O21** is the owner's direct request of 2026-11-18: the check-ins the owner relies on work from the phone with almost no steps. Progress photos sent by message join one check-in in Physique, and a button judges it and sends the scores back. A weigh-in is one short message with no AI. Physique gains a weekly check-in day with a reminder, which needs nudges that start on chosen weekdays only. And once a week, at a random moment inside hours the owner sets, Physique asks for a photo taken right then, judges appearance and grooming, and says what to do next, with last time's items marked done or not. The appearance check ships off and asks nothing until the owner switches it on. It runs after O19 and before the v1.1 outcomes.

**O22** is the owner's look at the tower door on 2026-11-18 and the direction approved from a mockup the same evening: the desktop as a console. It began as a third gate style beside `door` and `classic`: a status strip that is quiet when all is clear and says in red what is overdue and for how long, the glance slots as tiles above it, and, while open, a rail with a row per portal and a pane where one portal's body opens as a rectangle. The design system gains a `console` family (near-black surfaces, hairline borders, numbers in a fixed-width face, colour only for a state), which a body takes on when it is shown in the console. A body the owner always wants to see, such as Weight, can be kept open: it stays beside the console and comes back after a restart. Since 2026-11-19 the console is the desktop's only look and mode, with one list for what sits on it (ADR-0039, ADR-0040). The design is `docs/design/desktop-console.md`, the decisions are ADR-0038 to ADR-0040, and it runs after O21.

**O23** is the owner's direct request of 2026-11-19, right after O21 let Physique take photos by message: the bot becomes the way photos get from the phone to the PC. A Photos portal keeps every photo a door gets, also the ones Physique or Silas take, in its blobs, shows them in a gallery the owner views and cleans up, and writes each as a plain file into a folder the owner sets for that portal; a delete in the gallery removes both. A photo with no caption goes to Photos alone, and Physique takes a photo by its words or while its own ask is open. It runs after O22 and before the v1.1 board. ADR-0041 records the owner's three choices: Photos sees every door photo, a portal may have a folder of its own (ADR-0013 otherwise holds), and a bare photo is no longer a check-in.

**O24** is the owner's direct request of 2026-11-20: the plan as a list of foods, meals as optional folders, and a text in the evening when something was forgotten. The reminder is a nudge of the meal portal master whose text the portal writes at send time (one small hook in core, no AI); the list is a data decision (ADR-0043) that upgrades the stored plan once, keeping every tick. It runs after O23 and before the v1.1 board.

**O26** is the owner's direct request of 2026-11-20: a to-do list built for an ADHD brain. The owner works best rotating through tasks in different areas of life over the day, on short timers, and keeping that rotation in their head got chaotic. A To-do portal (#943) shows one task at a time with a visible countdown, rotates across at most three of the owner's coloured areas a day, offers a 5-minute starter and a pause between blocks, never shows guilt (no overdue counts, never red), turns a photo of a space into a few tips and a short list, and finds patterns in what was done (stuck tasks, blocks that run over, chores that repeat). Every AI call is the owner's press, capped; the rest is deterministic. It takes the things-and-timers part of #149, which keeps the calendar and the lights. It runs after O24 and before the v1.1 board.

**O27** is the owner's direct request of 2026-11-21: the command bar, a window that opens on a hotkey and goes when it loses the focus, becomes a prompt that is always at the foot of the console. An ADR comes first (#973): the prompt stays a window of its own under a token with only the `commands` scope, a line after a slash is a command, any other line goes to Silas under the caps, and a turn from the prompt holds every write, whatever `may` says, until the owner has seen it. Then the row itself (#974), the plan (#975: one loose message about a day becomes a list of entries across the portals, built from the held calls, run with no AI on the owner's Save), its checklist under the prompt (#976), and the first change to the app itself, the console's tiles (#977). Everything the prompt changes is a declared action with a contract, which is how later rounds reach the layout and the look without the prompt ever writing or running code; how far that goes is the owner's call, kept as a draft on the Project. It runs after O26 and before the v1.1 board.

**O28** is the owner's direct request of 2026-11-22: a shopping list as a section of the To-do portal, apart from the timed tasks and the rotation, that works with the Deals portal. The list comes first (#980). Then Deals answers, with no AI, what it already knows each thing costs and where: the last hunt's best offer, the owner's own receipts and the last Amazon price through `amazon.usual` (#982), and looks up the rest on the owner's press, item by item as ADR-0045's capped hunts, only as many as today's budget holds. The list then shows the cheapest place beside each thing, the stores with their subtotals, and sends the Amazon ones to the Amazon basket as the owner's own press (#983). Ticking a thing bought tells Deals, so it learns what the owner buys. The same run makes every dropdown in the hub, the console and the portal bodies dark with bright text (#981), which the owner found unreadable in the To-do body. It runs after O27 and before the v1.1 board.

**O29** is the owner's direct request of 2026-11-22, the second round of the prompt: one message and one reply becomes a conversation. An ADR comes first (#998): a chat keeps one plan open that later turns add to and take from, what Silas recommends is said and joins the list only on the owner's yes, the chat's window may read its own turns and nothing else, and Telegram plans first only when a message makes two or more changes or is sent with `/plan`. Then the open plan in core (#999), the chat that stays open above the prompt (#1001), Silas reading each portal's daily lines over a stretch of days through one tool and writing a weekly report on request (#1000), and the same way of talking in Telegram (#1002). Reading back uses the daily summary as it is; the numbers and trends stay O6's (the timeline, the catalog and the stats module). The owner's answer to how far the prompt goes is on the Project: far, one declared action at a time, with a card Silas makes from data next. It runs after O28 and before the v1.1 board.

**O25** is the owner's decision of 2026-11-20, the day the repo went private: what is worth showing becomes a second, public repo, a starter a friend can clone and run. It is never shared history: a one-way export (`scripts/export-starter.ts`) copies an allow-list of paths, rebuilds the plugin lists for the portals that ship (`example`, `hue`), swaps in the starter's own README and AGENTS.md, and refuses to finish when a word that must never leave is in the output; the owner pushes the result as one commit per release. The licence comes first (#170, moved here from O11: MIT for the starter, this repo as it is), then the export, a getting-started page, a demo home with lights that work without a bridge, a first-portal tutorial over the scaffold and the create-plugin skill, and the starter's README, AGENTS.md and CI. The owner's own portals, their prompts, the data home, the planning and the story stay here. It runs after O20 and before the coach, because it exports the platform as it stands and depends on nothing the coach adds.

**O14** is the owner's first priority of 2026-11-16: a reminder that cannot be dismissed. A nudge (#145, moved here from O5 with #146) gains typed steps, and one of them is a lock: when a goal with a time is not met, a room's lights turn red and are held red until it is met, then put back as they were. The lights portal carries the lock out, core's nudge engine starts and ends it, and a portal of its own keeps the score, counted so that getting there first is always worth more than fixing a red light. It reverses #145's old rule that a cue never changes a light's state, with the owner's OK.

**O15** connects the Echo, the owner's second priority: a Matter bridge the hub exposes on the home network, with switches a voice can turn on (events for automations) and sayings the hub triggers (spoken by a routine the owner makes once). Its first issue is an ADR with a spike, because the bridge is the hub's first listener outside loopback and because the spoken path rests on a point only the owner's own Echo can prove.

**O20** is the Workshop portal, after the owner's two priorities and before the coach: the project's own staged builds, waiting calls and runs become a portal. A staged build arrives as a message with one button and installs with the same backup, health check and swap back as by hand; a call that waits on the owner arrives as a question with buttons, one at a time, and the answer is written on the board; a chosen light shows that a run is waiting or has finished. Its first issue is an ADR, because a press that starts an install is a security path and an updater stays under "Not now": nothing is downloaded and nothing installs without the owner's press.

**O17** gives Silas senses, as portals with their own switches: home or away, places from a location the owner shares over Telegram, what the PC is being used for, and the lights portal's motion sensors and buttons. An ADR on what may be sensed and how it is kept comes first. It sits between O5 and O6 because O6's timeline and routine finder are only as good as the events they are fed.
