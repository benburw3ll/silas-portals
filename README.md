<p align="center"><img src="docs/readme/threshold.svg" width="960" alt="A dark starfield with portals for Lights, Front Door and WHOOP; Silas, a goggle-wearing gremlin scientist in a lab coat, moves between them with floating logic symbols" /></p>

<h1 align="center">Silas Portals</h1>

<p align="center"><b>One local hub. Eight portals. Silas can cross them all.</b></p>

Follow the gremlin scientist through the portals. **Silas** is one assistant, and each **portal** is an area of life with its own data, actions and widgets. The hub runs on an always-on Windows PC. The desktop widgets, the hub window and Telegram are **doors** into that same system; [phone, web chat and MCP are on the map](docs/ARCHITECTURE.md#roadmap).

The moving Silas is an illustration of how the system fits together. In the running app, he is the assistant you can ask to read or act through the portals.

## The portal atlas

Each arch opens on something real. The eight portals in the current build are:

```text
╭────────────────────╮  ╭────────────────────╮  ╭────────────────────╮  ╭────────────────────╮
│       LIGHTS       │  │     FRONT DOOR     │  │     MEAL PLAN      │  │       USAGE        │
│   rooms / scenes   │  │     live view      │  │   meals / plans    │  │     AI limits      │
│   color / moods    │  │ events / snapshots │  │    supplements     │  │    cost ledger     │
│    · 0 1 0 1 ·     │  │    · 0 1 0 1 ·     │  │    · 0 1 0 1 ·     │  │    · 0 1 0 1 ·     │
│  ╭──────────────╮  │  │  ╭──────────────╮  │  │  ╭──────────────╮  │  │  ╭──────────────╮  │
│  │              │  │  │  │              │  │  │  │              │  │  │  │              │  │
╰──╯              ╰──╯  ╰──╯              ╰──╯  ╰──╯              ╰──╯  ╰──╯              ╰──╯

╭────────────────────╮  ╭────────────────────╮  ╭────────────────────╮  ╭────────────────────╮
│     GRATITUDE      │  │       WEIGHT       │  │       WHOOP        │  │      PHYSIQUE      │
│   daily prompts    │  │  trend / averages  │  │   sleep / strain   │  │  photos / reviews  │
│     reflection     │  │   logging streak   │  │      recovery      │  │    inspiration     │
│    · 0 1 0 1 ·     │  │    · 0 1 0 1 ·     │  │    · 0 1 0 1 ·     │  │    · 0 1 0 1 ·     │
│  ╭──────────────╮  │  │  ╭──────────────╮  │  │  ╭──────────────╮  │  │  ╭──────────────╮  │
│  │              │  │  │  │              │  │  │  │              │  │  │  │              │  │
╰──╯              ╰──╯  ╰──╯              ╰──╯  ╰──╯              ╰──╯  ╰──╯              ╰──╯
```

**Lights** can set a Hue room or scene. **Front Door** brings Ring events, snapshots and live view. **Meal Plan** keeps meals and supplements together. **Usage** shows plan limits and the AI ledger. **Gratitude** gives daily prompts and reflection. **Weight** follows the trend. **WHOOP** brings sleep, strain and recovery. **Physique** keeps progress photos and reviews.

## Inside a portal

<p align="center"><img src="docs/readme/portal-screen.svg" width="960" alt="Illustrated Silas Portals hub: eight portals on the left, a Lights room with warm amber controls in the center, and Silas answering a request on the right" /></p>
<p align="center"><sub>Illustrated interface with sample data. <a href="#current-build">See the current build</a>.</sub></p>

Ask Silas to make the living room cozy and he can act through **Lights**. Ask how you slept and he can read **WHOOP**. Say “from now on…” and he can keep a standing instruction. It is the same assistant each time, with the same core behind every door.

```text
  DESKTOP WIDGETS ──┐
  HUB WINDOW ───────┼──► SILAS / CORE ──► THE PORTALS
  TELEGRAM ─────────┘
```

The larger world is taking shape in [the roadmap](docs/ARCHITECTURE.md#roadmap): portals passing events and actions through core, deterministic automations, portal masters, nudges, memory, more screens and artistic themes. Silas's standing rules work today; the richer cross-portal routines in that roadmap are still being built.

## Current build

<details>
<summary><b>Open the running desktop and Telegram screens</b></summary>

<br />

<p align="center"><img src="docs/readme/desktop.png" alt="Current Windows desktop with Silas Portals widgets" /></p>
<p align="center"><img src="docs/readme/widgets.png" alt="Current Lights, Front Door, Meal Plan, Usage, Gratitude, Weight, WHOOP and Physique widgets" /></p>
<p align="center"><img src="docs/readme/telegram.png" alt="Current Telegram conversations with Silas" /></p>
<p align="center"><sub>These screenshots use made-up data.</sub></p>

</details>

## What holds the world together

- **Local first.** Core runs on the owner's PC and listens on `127.0.0.1`. Personal data leaves it only for Claude when an AI feature needs it and Telegram when the assistant is used there.
- **One core, not eight disconnected apps.** Tauri 2 owns the Windows shell; a headless TypeScript core owns the portals, jobs, events, SQLite data and Silas. React renders the hub and widget windows.
- **Limits and secrets.** AI calls go through a shared cost ledger with hard caps. Tokens are encrypted with a key in Windows Credential Manager. Logs keep counts and timings, not messages, journal text or health data.

The first version used PowerShell widgets and a Node hub. It was retired when every widget and Silas moved to this platform on 2026-11-05; the [`v0.1-final` tag](https://github.com/benburw3ll/silas-portals/tree/v0.1-final) keeps the old code, and the [migration history](docs/migration/status.md) records the move.

## Explore the source

- [AGENTS.md](AGENTS.md) — terms, repo rules and how to work here.
- [Architecture and roadmap](docs/ARCHITECTURE.md) — the hub, portals, doors and what comes next.
- [Decision records](docs/adr/README.md) — why the system is built this way.
- [README art source](docs/readme/src/build-portal-art.mjs) — regenerates the illustrated portal scenes with `node docs/readme/src/build-portal-art.mjs`.

```bash
pnpm install
pnpm check
```
