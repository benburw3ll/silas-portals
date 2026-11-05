# WidgetButler architecture (v2)

WidgetButler is a desktop companion for Windows. It puts small always-on widgets on the desktop, and an assistant (Telegram today) can read and act on everything those widgets know: lights, doorbell, health data, meals, journal, weight. This document describes the platform being built to replace v0.1. Why each choice was made is in [adr/](adr/README.md). What has been ported so far is in [migration/status.md](migration/status.md). The v0.1 design is kept in [legacy/ARCHITECTURE-v0.1.md](legacy/ARCHITECTURE-v0.1.md).

## Big picture

```mermaid
flowchart LR
  subgraph Shell["apps/desktop (Tauri 2, Rust)"]
    Tray[Tray + hotkey]
    WM[Window manager]
  end
  subgraph UI["apps/ui (React, in WebView2)"]
    Hub[hub.html]
    W[widget.html#/plugin]
  end
  subgraph Core["apps/core (Node 26, TypeScript, headless)"]
    API[HTTP /v1 + WS /v1/events]
    Plugins[plugins: actions, jobs, importers]
    AI[AI service + caps ledger]
    Asst[Assistant + Telegram]
    DB[(SQLite)]
    Sec[Secrets]
  end
  Shell -- spawns, Job Object, stdin lifeline --> Core
  WM --> Hub & W
  Hub & W -- HTTP/WS, scoped token --> API
  API --> Plugins --> DB
  Plugins --> AI --> Claude[(Claude API)]
  Asst --> AI
  Asst <--> Telegram[(Telegram)]
  Plugins <--> Ext[(Hue, WHOOP, Ring...)]
  Core -. forward bridge, during migration .-> Legacy[v0.1 hub :8766]
```

- **Core** is the product. It's a headless TypeScript service that owns all behaviour and data. It never depends on the shell, so the same code can later run as a hosted backend.
- **Shell** is thin. It owns the tray, the hotkey, autostart, single-instance, the windows and core's lifetime. It contains no business logic.
- **UI** is one React app. It renders the hub window and every widget window, and talks only to core.

## Repository layout

| Path                          | What                                                                                                                                                                          |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/core/`                  | The core service: `http/`, `db/`, `secrets/`, `auth/`, `ai/`, `events/`, `jobs/`, `plugins/`, `legacy/` (forward bridge, importers' helpers), `profile/`, `layout/`, `cli.ts` |
| `apps/desktop/`               | The Tauri 2 shell: `src-tauri/src/{main,core_proc,core_api,windows,tray,shortcuts,selftest}.rs`, `src-tauri/src/win/` (subclass, job object), `capabilities/`                 |
| `apps/ui/`                    | The Vite + React app with `hub.html` and `widget.html`                                                                                                                        |
| `packages/sdk/`               | `definePlugin`, `defineAction`, `defineJob`, manifest and contract types. `sdk/react` holds the client and the hooks `useAction`, `useQuery`, `useEvent` and `useHost`        |
| `packages/ui/`                | Design tokens and components (below)                                                                                                                                          |
| `packages/tsconfig/`          | Shared strict TypeScript configs                                                                                                                                              |
| `plugins/<id>/`               | One plugin: `manifest.ts`, `contract.ts`, `server/`, `ui/`, `migrations/`, `fixtures/`, `test/`                                                                               |
| `scripts/`                    | `gen-plugins`, `check-plugins`, `bundle-core`, `guard-paths`                                                                                                                  |
| `docs/`                       | This file, ADRs, migration status and checklists, testing checklists                                                                                                          |
| `hub/`, `widgets/`, `shared/` | **Legacy v0.1.** Frozen: bug and security fixes only. Retired in M8.                                                                                                          |

## Core

**Process**

- Core binds `127.0.0.1` on a free port and writes `{port, pid, apiVersion}` atomically to `<data home>\core.json`.
- It exits when its stdin closes. The shell holds the other end, so core dies with the shell.
- Data home: `%LOCALAPPDATA%\WidgetButler`, or `WIDGETBUTLER_HOME` in dev and tests (ADR-0007).

**API** (ADR-0005)

- Hono on `@hono/node-server`, versioned under `/v1`.
- Only `/v1/health` is open. Everything else needs a bearer token: tokens are stored hashed, looked up in a `Map` and carry scopes.
- Core accepts only the Host `127.0.0.1:<port>` and the app's own Origins.

**Actions**

- Every behaviour is an action, defined once with zod input and output schemas.
- An action is exposed as `POST /v1/actions/<plugin>.<name>`, as a Claude tool for the assistant, as a Telegram command where useful, and as a UI hook.

**Events**

- Typed topics on the `/v1/events` WebSocket. Core keeps the last value per topic, so a widget gets the current state when it subscribes and never polls.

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
- Plugins reach only their own secrets (`<id>.<name>`), read-only in shadow mode. They also get image blobs in the data home and one-time OAuth callbacks on ports their manifest declares (ADR-0016).

**AI** (ADR-0008)

- `@anthropic-ai/sdk` on the native Messages API, with task profiles (model, effort, max tokens) and prompt caching.
- Every call goes through the `Ledger`. Caps are reserved before the call and settled after it.
- During the migration, the ledger is shared with v0.1's `ai-usage.jsonl`.

**Assistant and Telegram** (ADR-0011)

- **The assistant** is part of core, not a plugin: a tool loop over every action that is a tool, with v0.1's rules, tool switches and limits, chat memory in SQLite, and the exact prompt shown in the hub's Assistant tab.
- **Telegram:** core owns the one `getUpdates` poller once it is cut over. Plugins answer their own commands, and may claim exact plain messages before the assistant, without AI (ADR-0014). Plugins declare alerts, which core sends with buttons that come back to the plugin, holding repeats back by key (ADR-0015). Commands and buttons core doesn't know go to v0.1's hub, which still sends the alerts of widgets not yet ported.

**Owner profile**

- Name, timezone, units, export folders, and an "about me" the AI may use.
- Nothing personal lives in code or prompts.

**Logs**

- pino JSON logs, rotated. They record ids, counts and durations, never message, journal or health text. Secrets are redacted.

## Plugins (ADR-0006)

A plugin is the product unit: the widget(s), data, integrations and assistant tools for one area, such as Hue or Weight. Plugins are workspace packages compiled in at build time through generated `plugins.gen.ts` files; turning one on or off is a setting. A plugin declares:

- **manifest:** id, name, version, `apiVersion`, widgets (entry component, default size, design family), connections, permissions, settings schema;
- **contract:** zod schemas for actions, events and settings;
- **server:** actions, jobs, its own tables (`ctx.db`, named `<id>_...`) and migrations, and an idempotent importer from v0.1 files;
- **replaces** (a port of a v0.1 widget): the widget and its hub actions. The plugin runs in `shadow` mode until `cli plugins mode <id> write` cuts it over (ADR-0012);
- **ui:** React components rendered in a widget window;
- **tests:** with synthetic fixtures only.

`scripts/check-plugins.mjs` verifies the wiring. The `create-plugin` skill (M2) scaffolds a new plugin.

## Shell and windows (ADR-0001, ADR-0010)

- **Core's lifetime:** the shell starts core with its data home, a fresh admin token and a stdin lifeline, inside a Job Object that kills core if the shell dies. If core exits, the shell restarts it with a growing backoff and reopens every window against the new core.
- **Widget windows:** one per plugin that has a widget (`GET /v1/plugins`).
  - They are transparent and undecorated, with no shadow.
  - They are kept out of the taskbar, Alt+Tab and Task View with `WS_EX_TOOLWINDOW`.
  - They are kept at the bottom of the z-order. A Win32 subclass enforces both, because Tauri's own flags don't stick on Windows.
  - They are shown without taking the focus, and sized to their widget: the page measures itself and asks the shell to fit the window, so a widget never scrolls.
  - "Hidden" means really hidden, not transparent: widgets refetch when shown again.
  - They share one WebView2 renderer process, which saves about a quarter of the memory. A crashed renderer reloads its windows.
- **Hub window:** an ordinary window, opened from the tray or by launching the app again.
- **Layout:**
  - Core keeps each widget's place and lock; the shell does the geometry.
  - A place is saved per setup (the set of monitors connected), in logical pixels from the top-left of a monitor's work area, so docked and undocked each keep their own arrangement.
  - A new setup borrows the newest place on a monitor it still has. A widget with no place goes down the right edge of the primary monitor.
  - Widgets are pulled fully on-screen after a drag, and placed again when monitors or the taskbar change.
  - A widget drags by its header when unlocked (v0.1's pin; widgets start locked), or from anywhere in edit mode (the tray's "Arrange widgets").
  - v0.1's places and locks come over with `cli layout import-legacy <widget>` at each widget's cutover.
- **Window security:**
  - Each window type has a capability file. Widget windows may only fit their own window, read and change its lock, and start a drag of it; the hub gets no shell API at all.
  - The CSP allows `connect-src` to core's loopback address only.
  - Each window gets its own token from core, kept in core's memory only (`plugin:<id>` for a widget, admin for the hub). An init script injects it, never a URL or the HTML.
- **Hotkey:** Ctrl+Alt+Shift+W toggles all widgets while v0.1's tray still holds Win+Shift+W (until M8).
- **Checks:** a self-test (`--selftest`) checks the window behaviour from Win32 and core's restart; [testing/desktop-checklist.md](testing/desktop-checklist.md) is the full checklist.

## Design system (`packages/ui`)

The look is kept from v0.1 and turned into tokens, so every widget matches and theming is possible later. It's dark only for now. There are two families:

- **Glass** (most widgets):
  - Card fill `rgb(22 22 26 / .87)`, radius 20, a 1px `#ffffff22` border and a soft drop shadow.
  - Inner cards radius 16.
  - Segoe UI Variable. iOS-style accents: green `#34C759`, orange `#FF9F0A`, red `#FF453A`, gold `#FFD27A`, blue `#8FB8FF`.
  - Pill toggles, white-fill sliders, 350 ms fade-in.
- **Panel** (data-dense dashboards such as weight and WHOOP), in the Grafana style:
  - Background `#111217`, panels `#181B1F` with `#2A2D35` borders, radius 3–6.
  - Text `#CCCCDC`, numbers in Cascadia Mono.
  - Series green `#73BF69`, yellow `#FADE2A`, blue `#5794F2`, orange `#FF9830`.

Components: GlassCard, Panel, Stat, Dial, Sparkline, ProgressBar, Toggle, Slider, Button, LockPin, StaleBadge. A `/gallery` route in the UI shows them all.

## Security and privacy model

- **Network:** everything is local. Core listens on loopback only, with Host/Origin checks and scoped tokens. Personal data leaves the machine only to Claude (for AI features) and Telegram (for the assistant).
- **Secrets:** they never touch disk unencrypted and never reach the UI or the logs.
- **Repository:** no personal data ever. Tests use synthetic fixtures, and hooks plus CI block `data/`, `secrets/`, `archive/` and secret-shaped strings.
- **Consent:** body photos and health data go to the AI only after an explicit consent screen (M6).
- **Plugin code:** AI-generated or third-party plugins will run sandboxed (iframe + postMessage + permission manifest) under a future ADR. Built-in plugins are trusted code.

## Migration (ADR-0002)

v0.1 keeps running beside the new platform.

- **Forward bridge:** core exposes each legacy action as `legacy.<name>`. Porting a plugin replaces those proxies with native actions.
- **Port order:** usage, weight, gratitude, hue, meal, whoop, physique, ring. The assistant and Telegram move to core in M3 (ADR-0011), and until each plugin is ported, Telegram commands and buttons core doesn't know are handed to v0.1.
- **Each port** follows [migration/cutover-template.md](migration/cutover-template.md): shadow mode, then cutover, with a 7-day rollback.
- **Single-owner resources** are handed over at hard cutovers: the Telegram poller, the Ring and WHOOP rotating tokens, and Win+Shift+W.

## Roadmap

| Milestone               | Outcome                                                                                                                                  |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| M0 Foundations          | Repo hygiene, ADRs, workspace, hooks, CI, v0.1 security hotfix, tag `v0.1.0`                                                             |
| M1 Core                 | Core service: storage, secrets, auth, plugin SDK, events, jobs, AI service with the shared ledger, owner profile, forward bridge, bundle |
| M2 Shell + first plugin | Tauri shell, design system, UI app, layout, the `usage` plugin cut over, `create-plugin` skill                                           |
| M3 Assistant            | Telegram and the tool loop move to core                                                                                                  |
| M4                      | Weight, Gratitude (Documents export)                                                                                                     |
| M5                      | Hue, Meal, alerts framework                                                                                                              |
| M6                      | WHOOP, Physique                                                                                                                          |
| M7                      | Ring (WebRTC live view)                                                                                                                  |
| M8                      | Retire v0.1. The finish line: everything runs on the new platform                                                                        |
| M9 Productize           | Optional, only if the owner decides to sell: onboarding/Connections, installer, signing, updater, crash reporting, `v1.0.0`              |
| Later                   | Optional, like M9: sandboxed AI-made plugins, hosted AI proxy (SaaS), macOS                                                              |
