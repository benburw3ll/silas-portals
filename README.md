<p align="center">
  <img src="docs/readme/logo.svg" width="96" alt="WidgetButler logo, a gold bow tie" />
</p>

<h1 align="center">WidgetButler</h1>

<p align="center">
  <b>Your desktop, with a butler.</b><br />
  Glanceable widgets for your lights, doorbell, sleep, meals, weight and journal,<br />
  and an AI assistant on Telegram that can see and run all of them.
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
  <img src="docs/readme/desktop.png" alt="A Windows desktop with WidgetButler's widgets (gratitude, weight, lights, WHOOP, meal plan, front door) and a notification: someone's at the front door, so the porch light went on" />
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
  <img src="docs/readme/telegram.png" alt="Two phone chats with the WidgetButler bot. Left: logging a weight, asking about sleep and the meal plan, and setting the lights for a movie. Right: a doorbell photo with buttons, a lights-left-on prompt, and a new rule set in plain English" />
</p>

The assistant is Claude with a tool for everything the widgets can do. No commands to learn:

> _"turn everything off, I'm heading out"_ · _"who came to the door today?"_ · _"show me the front door"_ ·
> _"what did I weigh a month ago?"_ · _"add a banana to breakfast"_ · _"how much have I spent on AI this month?"_

## 🤖 It doesn't wait to be asked

Each widget knows something. The butler puts them together.

| When…                                | WidgetButler…                                                                                                                      |
| :----------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| 🛎️ **Someone rings after dark**      | turns on the porch light, sends the snapshot to your phone, and tells you who it looks like: _"delivery driver with a pizza box"_. |
| 💡 **A room's been lit for hours**   | asks whether to turn it off, with one-tap **Turn off** and **Snooze** buttons. ✅                                                  |
| 😴 **You wake up in the red**        | sees a WHOOP recovery under 34%, brings the lights up slow and warm, and suggests swapping today's heavy session for the rest day. |
| 🌅 **Your alarm is 20 minutes out**  | fades the bedroom in like a sunrise, a little brighter if you slept well.                                                          |
| 📦 **A parcel lands on the step**    | sends you the photo while you're out, and reminds you to grab it when you're home.                                                 |
| 🍽️ **9 PM, supplements unticked**    | nudges you before the day closes.                                                                                                  |
| 🙏 **Bedtime, journal still empty**  | sends tonight's gratitude prompt to Telegram, so you can answer from bed.                                                          |
| ⚖️ **A new low on the scale**        | celebrates it, and spots a plateau before you do.                                                                                  |
| 🎬 **You say "movie time"**          | dims the living room to 10%, turns off the kitchen, and holds doorbell alerts to a silent photo until the credits.                 |
| 🌙 **Late, office still blazing**    | drops it to a warm 30% so your eyes get the hint.                                                                                  |
| 💸 **The AI budget is nearly spent** | tells you, and stops at the cap: $1 a day and $5 a month, hard limits on every call. ✅                                            |
| 🗣️ **You say "from now on…"**        | makes it a standing rule: _"from now on, after 10 PM just send the photo, don't buzz me"_. ✅                                      |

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

WidgetButler is mid-rebuild. v0.1 (PowerShell widgets and a Node hub) still runs most widgets while each one is ported to the new platform. Usage, Weight, Gratitude and the assistant have moved so far: see [migration status](docs/migration/status.md).

## 🛠️ For developers

| Read                                                 | For                                                                            |
| ---------------------------------------------------- | ------------------------------------------------------------------------------ |
| [AGENTS.md](AGENTS.md)                               | How to work in this repo: hard rules, workflow, legacy runbook. Read it first. |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)         | The target design and roadmap                                                  |
| [docs/adr/](docs/adr/README.md)                      | Why each technical decision was made                                           |
| [docs/migration/status.md](docs/migration/status.md) | Which widgets are ported                                                       |

```bash
pnpm install
pnpm check
```

- `apps/`, `packages/`, `plugins/`: the new platform, a pnpm workspace. See AGENTS.md "New platform".
- `hub/`, `widgets/`, `shared/`: legacy v0.1. Frozen: bug and security fixes only.
- `docs/`: architecture, ADRs, migration notes. `docs/legacy/` holds the v0.1 design.
- `data/`, `secrets/`, `archive/`: runtime state, keys and old files. Gitignored, never committed.
- `docs/readme/`: the pictures above. They're HTML mockups with made-up data (`docs/readme/src/`); `node docs/readme/src/render.mjs` re-renders them with a local Chrome or Edge.

<details>
<summary><b>v0.1 at a glance</b> (the legacy widgets, their folders and data)</summary>

<br />

Usage, Weight and Gratitude are cut over to the new platform; their v0.1 folders stay until rollback ends. See [migration status](docs/migration/status.md).

| Widget             | Folder              | What it shows                                                                                                                                                         | Data                                                                               |
| ------------------ | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Usage              | `widgets/usage`     | Codex limits, Claude plan limits, Claude API spend vs. the AI caps                                                                                                    | hub `GET /ai/usage` (`data/ai-usage.jsonl`), `data/claude-limits.json`             |
| Gratitude          | `widgets/gratitude` | Daily gratitude prompts + AI reflection                                                                                                                               | `Documents/Gratitude`, `data/gratitude-prompts.json`, `data/reflection-cache.json` |
| Physique           | `widgets/physique`  | Photo check-ins, AI "Judge me", inspiration                                                                                                                           | `Documents/Physique`                                                               |
| Hue                | `widgets/hue`       | Rooms, colour picker, AI mood, on-for time                                                                                                                            | Hue bridge, `secrets/hue.json`, `data/hub/hue-onsince.json`                        |
| Meal plan & split  | `widgets/meal`      | Meals/supplements/pins, split, End day, AI edit/ask                                                                                                                   | `data/meal-plan.json`, `data/meal-tracker.json`                                    |
| Weight             | `widgets/weight`    | Daily weigh-in, 4 Grafana-style panels                                                                                                                                | `Documents/Weight/weight-log.csv`                                                  |
| Ring               | `widgets/ring`      | Doorbell snapshot, events, live view (local server on 127.0.0.1:8765)                                                                                                 | `secrets/ring-token.json`, `data/ring/`                                            |
| WHOOP              | `widgets/whoop`     | Recovery, strain, sleep dials + 7-day chart                                                                                                                           | `secrets/whoop-*.json`, `data/whoop/latest.json`                                   |
| Hub / Telegram bot | `hub`               | Plain-language messages routed by Claude to the right widget's tools, `/status` `/restart` `/hue` `/ring` `/usage` `/meal` `/rules`, alerts, hub window from the tray | `data/hub/` (`bot.json` = bot settings), `secrets/telegram.json`                   |

- **Startup:** the shortcut `Startup\WidgetButler.lnk` runs `hub\start-hub.vbs`, which starts `node hub\hub.mjs` hidden. The hub's supervisor then starts every widget and the Ring server.
- **Hub window:** left-click the tray icon. It has three tabs: **Widgets** (run/show/hide), **Bot** (owner, rules, tool switches, alerts, limits, the full system prompt) and **Usage** (AI spend). Win+Shift+W toggles all widgets.
- **AI:** Claude through the hub gateway (`POST /ai/chat`), capped at $1/day, $5/month and $5 total.
- **After a fresh clone:** run `npm install` in `hub\` and in `widgets\ring\`.

Details (layout, data files, restart, verify) are in AGENTS.md under "Legacy v0.1".

</details>
