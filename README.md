<p align="center">
  <img src="docs/readme/logo.svg" width="96" alt="Silas Portals logo, a lit gold doorway with an S in it" />
</p>

<h1 align="center">Silas Portals</h1>

<p align="center">
  <b>One personal hub, many portals.</b><br />
  Glanceable widgets for your lights, doorbell, sleep, meals, weight and journal,<br />
  and Silas, an AI assistant on Telegram that can see and run all of them.<br />
  <sub>A portal is any way in: the widgets, the hub window and Telegram today, then a phone, a web chat and MCP (<a href="docs/adr/0018-the-product-is-silas-portals.md">why the name</a>).</sub>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Windows_11-1a1b26?style=flat-square" alt="Windows 11" />
  <img src="https://img.shields.io/badge/Tauri_2-1a1b26?style=flat-square&logo=tauri&logoColor=24C8D8" alt="Tauri 2" />
  <img src="https://img.shields.io/badge/TypeScript-1a1b26?style=flat-square&logo=typescript&logoColor=3178C6" alt="TypeScript" />
  <img src="https://img.shields.io/badge/React-1a1b26?style=flat-square&logo=react&logoColor=61DAFB" alt="React" />
  <img src="https://img.shields.io/badge/Claude-1a1b26?style=flat-square&logo=claude&logoColor=D97757" alt="Claude" />
  <img src="https://img.shields.io/badge/Telegram-1a1b26?style=flat-square&logo=telegram&logoColor=26A5E4" alt="Telegram" />
</p>

<p align="center">
  <img src="docs/readme/desktop.png" alt="A Windows desktop with the Silas Portals widgets (gratitude, weight, lights, WHOOP, meal plan, front door) and a notification: someone's at the front door, so the porch light went on" />
</p>
<p align="center"><sub>Mockups with made-up data.</sub></p>

| 🖥️ On your desktop                                          | 📱 In your pocket                                                          | 🤖 On its own                                                                        |
| ----------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Eight always-on widgets. Glance, tap, get on with your day. | Text it like a person: _"make the living room cozy"_, _"how did I sleep?"_ | Doorbell rings after dark? Porch light on, photo on your phone, before you even ask. |

## 🖥️ On your desktop

<p align="center">
  <img src="docs/readme/widgets.png" alt="All eight widgets up close: Lights, Front door, Meal plan, Usage, Gratitude, Weight, WHOOP and Physique" />
</p>

|     | Widget         | What it does                                                                                                                     |
| --- | -------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 💡  | **Lights**     | Every Hue room at a glance. Toggle, dim, pick a scene, or type a mood (_"rainy Sunday, reading"_) and let Claude paint the room. |
| 🛎️  | **Front door** | Your Ring doorbell: live view, snapshots, and every ring, person and motion event.                                               |
| 🍽️  | **Meal plan**  | Your coach's plan as a daily checklist, with supplements and streaks. Import the plan from a PDF, then just ask it to change it. |
| 📊  | **Usage**      | Claude and Codex plan limits and the AI budget, so nothing runs out by surprise.                                                 |
| 🙏  | **Gratitude**  | Three entries a day with fresh AI prompts, and a _"Reflect on my journey"_ summary when you want the long view.                  |
| ⚖️  | **Weight**     | Daily weigh-ins as Grafana-style panels: the trend, a 7-day average, weekly averages and your logging streak.                    |
| 💪  | **WHOOP**      | Recovery, strain and sleep dials, plus the last seven days.                                                                      |
| 📸  | **Physique**   | Progress photo check-ins, an AI _"Judge me"_ review with scores, and an inspiration board.                                       |

They sit behind your windows, stay out of Alt+Tab, lock in place, and one hotkey hides them all.

## 📱 Just ask

<p align="center">
  <img src="docs/readme/telegram.png" alt="Two phone chats with Silas, the Telegram bot. Left: logging a weight, asking about sleep and the meal plan, and setting the lights for a movie. Right: a doorbell photo with buttons, the meal plan asking about the pizza, and a new rule set in plain English" />
</p>

Silas, the assistant, is Claude with a tool for everything the widgets can do. No commands to learn:

> _"turn everything off, I'm heading out"_ · _"who came to the door today?"_ · _"show me the front door"_ ·
> _"what did I weigh a month ago?"_ · _"add a banana to breakfast"_ · _"how much have I spent on AI this month?"_

## 🤖 It doesn't wait to be asked

Your doorbell app has never heard of your meal plan, and your scale has never seen your progress photos. Silas Portals sees every widget at once, so it can do things none of their own apps can do alone.

| When…                                           | Silas Portals…                                                                                                                          | Combines                        |
| :---------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------ |
| 🛎️ **Someone rings after dark**                 | turns on the porch light, sends the snapshot to your phone, and tells you who it looks like: _"delivery driver with a pizza box"_.      | Front&nbsp;door, Lights         |
| ⚖️ **It's 11 AM and you haven't weighed in**    | turns the office lights on, bright red, until you step on the scale.                                                                    | Weight, Lights                  |
| 📋 **It's check-in day**                        | builds your coach's check-in for you: 7-day average, change since last week, and fresh photos scored by _"Judge me"_, ready to forward. | Weight, Physique                |
| 📄 **Your coach sends a new plan**              | takes the PDF straight from Telegram, imports it, shows you what changed, and carries your supplements over.                            | Meal&nbsp;plan, Assistant       |
| 📉 **Your weekly average stalls for two weeks** | spots the plateau, works out whether it's the plan or how closely you've followed it, and drafts the question for your coach.           | Weight, Meal&nbsp;plan          |
| 😴 **You wake up in the red**                   | sees a WHOOP recovery under 34%, swaps today's heavy session for a rest day, and moves the meal plan to rest-day portions.              | WHOOP, Meal&nbsp;plan           |
| 🍕 **A delivery shows up at dinner time**       | asks if it's off the plan, logs it as a cheat meal, and drops tonight's shake to make room.                                             | Front&nbsp;door, Meal&nbsp;plan |
| 🧠 **The month ends with AI budget to spare**   | spends it on a deep review: every check-in photo side by side against your weight trend, what's changed, and what to push next.         | Usage, Physique, Weight         |
| 🗓️ **It's Sunday evening**                      | sends one weekly briefing: weight trend and projected goal date, days on plan, recovery, physique score, and who came to the door.      | Everything                      |
| 🗣️ **You say "from now on…"**                   | makes it a standing rule: _"from now on, after 10 PM just send the photo, don't buzz me"_. ✅                                           | Assistant                       |

<sub>✅ runs today. The rest are ideas for the alerts framework on the roadmap.</sub>

## 🔒 Built to be trusted

- **Local first.** Everything runs on your PC and listens on 127.0.0.1 only. Your data leaves it only for Claude (AI features) and Telegram (the assistant).
- **Hard AI caps.** Every call is counted against a daily, monthly and lifetime budget. There's no way around them.
- **Secrets stay secret.** Tokens are encrypted, with the key in Windows Credential Manager, and never reach the UI or the logs.
- **Quiet logs.** They record counts and timings, never your messages, journal or health data.

## 🧱 Under the hood

| Piece         | Built with                                                                                                  |
| ------------- | ----------------------------------------------------------------------------------------------------------- |
| Desktop shell | Tauri 2 (Rust): the tray, the hotkey, start with Windows, transparent widget windows that stay behind yours |
| Core          | Headless TypeScript on Node: plugins, jobs, live events, SQLite, the AI service and the assistant           |
| Widgets       | React in WebView2, one design system with two looks: glass cards and Grafana-style panels                   |
| AI            | Claude, with prompt caching and a cost ledger                                                               |
| Assistant     | A Telegram bot whose tools are the plugins' actions                                                         |

This is the app's second version. The first, v0.1, was PowerShell widgets and a Node hub; every widget and the assistant moved to this platform one at a time, and v0.1 was retired on 2026-11-05 (the tag `v0.1-final` keeps it). How each piece moved is in [migration history](docs/migration/status.md).

## 🛠️ For developers

| Read                                                 | For                                                                                |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [AGENTS.md](AGENTS.md)                               | How to work in this repo: hard rules, workflow, verifying a change. Read it first. |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)         | The design and the roadmap                                                         |
| [docs/adr/](docs/adr/README.md)                      | Why each technical decision was made                                               |
| [docs/migration/status.md](docs/migration/status.md) | How each v0.1 widget moved over (history)                                          |

```bash
pnpm install
pnpm check
```

- `apps/`, `packages/`, `plugins/`: the app, a pnpm workspace. See AGENTS.md "Platform".
- `docs/`: architecture, ADRs, testing checklists, and the migration history. `docs/legacy/` holds the v0.1 design.
- `data/`, `secrets/`, `archive/`: gitignored and never committed. The app keeps its data in `%LOCALAPPDATA%\SilasPortals`, outside the repo.
- `docs/readme/`: the pictures above. They're HTML mockups with made-up data (`docs/readme/src/`); `node docs/readme/src/render.mjs` re-renders them with a local Chrome or Edge.
