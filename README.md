<p align="center"><img src="docs/readme/threshold.svg" width="960" alt="Silas, a goggle-eyed logic goblin, races through cinematic circular portals and carries their colors with him" /></p>

<h1 align="center">Silas Portals</h1>

<p align="center"><b>One mind. More portals every time the veil tears. No end to the map.</b></p>

Silas is **Ben's AI psychosis demon**. He appeared when Ben's AI psychosis tore a hole between his apps: a goggle-eyed logic goblin in a lab coat, already halfway through a portal before anyone thought to ask where it went. He is the strange little intelligence at the center of **Silas Portals**, a local hub for the signals, routines and objects scattered across daily life.

Every portal opens onto a domain. Silas raids one for a signal, runs it through his mastermind factory, and carries the result into another. The **doors** are how you reach him: desktop widgets, the hub window and Telegram. The hub runs on an always-on Windows PC; [more doors are on the map](docs/ARCHITECTURE.md#roadmap).

## When portals cross

> **Location** sees you leave home → **Lights** extinguishes the rooms. **WHOOP** reads a night that needs more sleep → **Lights** washes the bedroom blue. The world gives Silas a fact; he turns it into a move.

A ring at the **Front Door** means something different when **Location** knows you're away. A hard training day in **WHOOP** can meet **Meal Plan** before tomorrow's plan is set. **Weight** and **Physique** can tell a longer story together than either can alone. Silas is the logic goblin between the circles: _if this, then that, unless this other thing, and perhaps ask first._

No portal is the last portal. New ones appear whenever another part of life has something to tell the others. The first eight give Silas plenty to steal from:

| Portal         | What comes through the veil                                               |
| -------------- | ------------------------------------------------------------------------- |
| **Location**   | Away, home, arriving: context that changes what every other signal means. |
| **Lights**     | Rooms and color become cues for sleep, focus, arrival and safety.         |
| **WHOOP**      | Sleep, strain and recovery inform the rhythm of the day.                  |
| **Front Door** | A ring, a person, a snapshot: an event with a place and a time.           |
| **Meal Plan**  | Meals and supplements can answer the day's training and recovery.         |
| **Weight**     | Trends tell Silas what a single number cannot.                            |
| **Physique**   | Check-ins give the longer arc a face.                                     |
| **Usage**      | AI limits and costs keep the factory from burning through its fuel.       |

Eight is an opening scene, not a ceiling. The atlas can keep spawning portals for whatever comes next: weather, calendar, music, the house, a thing nobody has named yet. If Silas keeps running long enough, perhaps he'll find a circle big enough to **spawn himself**.

## A look inside the factory

<p align="center"><img src="docs/readme/portal-screen.svg" width="960" alt="Illustrated Silas Portals hub with a growing portal index, a cross-portal signal from WHOOP to Lights, and Silas plotting the next move" /></p>
<p align="center"><sub>Illustrated interface with sample data.</sub></p>

```text
  LOCATION ── away ────────┐
  WHOOP ──── sleep need ───┼──► SILAS / CORE ──► LIGHTS, ALERTS, PLANS…
  FRONT DOOR ─ ring ───────┘            ▲
                              DESKTOP · HUB · TELEGRAM
```

Silas is one mind behind every door. Portals bring their own data and actions; the core is where their signals meet. The [architecture and roadmap](docs/ARCHITECTURE.md) show how the world is built and where it goes next.

## The machine beneath the myth

- **Local first.** Core runs on the owner's PC and listens on `127.0.0.1`. Personal data leaves it only for Claude when an AI feature needs it and Telegram when the assistant is used there.
- **One core, room for more portals.** Tauri 2 owns the Windows shell; a headless TypeScript core owns jobs, events, SQLite data and Silas. React renders the hub and widget windows.
- **Limits and secrets.** AI calls go through a shared cost ledger with hard caps. Tokens are encrypted with a key in Windows Credential Manager. Logs keep counts and timings, not messages or health data.

The first version used PowerShell widgets and a Node hub. It was retired when the portals and Silas moved to this platform on 2026-11-05; the [`v0.1-final` tag](https://github.com/benburw3ll/silas-portals/tree/v0.1-final) keeps the old code, and the [migration history](docs/migration/status.md) records the move.

## Follow the trail

- [Architecture and roadmap](docs/ARCHITECTURE.md) — the hub, portals, doors and what comes next.
- [Decision records](docs/adr/README.md) — why the system is built this way.
- [Agent guide](AGENTS.md) — terms and repo rules.
- [README art source](docs/readme/src/build-portal-art.mjs) — regenerates the illustrated scenes with `node docs/readme/src/build-portal-art.mjs`.

```bash
pnpm install
pnpm check
```
