# WidgetButler

A desktop companion for Windows: small always-on widgets on the desktop (lights, doorbell, health, meals, journal, weight, AI usage), and an assistant on Telegram that can read and act on all of them.

**Status:** v0.1 (tagged `v0.1.0`) runs today: PowerShell widgets and a Node hub. It is being rebuilt as a product platform (a Tauri 2 shell, a TypeScript core and web-UI plugins). The two run side by side, and widgets are ported one at a time.

| Read                                                 | For                                                                            |
| ---------------------------------------------------- | ------------------------------------------------------------------------------ |
| [AGENTS.md](AGENTS.md)                               | How to work in this repo: hard rules, workflow, legacy runbook. Read it first. |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)         | The target design and roadmap                                                  |
| [docs/adr/](docs/adr/README.md)                      | Why each technical decision was made                                           |
| [docs/migration/status.md](docs/migration/status.md) | Which widgets are ported                                                       |

## Repository

- `apps/`, `packages/`, `plugins/`: the new platform, a pnpm workspace. Run `pnpm install`, then `pnpm check`. See AGENTS.md "New platform".
- `hub/`, `widgets/`, `shared/`: legacy v0.1. Frozen: bug and security fixes only.
- `docs/`: architecture, ADRs, migration notes. `docs/legacy/` holds the v0.1 design.
- `data/`, `secrets/`, `archive/`: runtime state, keys and old files. Gitignored, never committed.

## v0.1 at a glance

| Widget             | Folder              | What it shows                                                                                                                                                         | Data                                                                               |
| ------------------ | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Usage              | `widgets/usage`     | Codex limits, Claude plan limits, Claude API spend vs. the AI caps                                                                                                    | hub `GET /ai/usage` (`data/ai-usage.jsonl`), `data/claude-limits.json`             |
| Gratitude          | `widgets/gratitude` | Daily gratitude prompts + AI reflection                                                                                                                               | `Documents/Gratitude`, `data/gratitude-prompts.json`, `data/reflection-cache.json` |
| Physique           | `widgets/physique`  | Photo check-ins, AI "Judge me", inspiration                                                                                                                           | `Documents/Physique`                                                               |
| Hue                | `widgets/hue`       | Rooms, colour picker, AI mood, on-for time                                                                                                                            | Hue bridge, `secrets/hue.json`, `data/hub/hue-onsince.json`                        |
| Meal plan & split  | `widgets/meal`      | Meals/supplements/pins, split, End day, AI edit/ask                                                                                                                   | `data/meal-plan.json`, `data/meal-tracker.json`                                    |
| Weight             | `widgets/weight`    | Daily weigh-in, 4 Grafana-style panels                                                                                                                                | `Documents/Weight/weight-log.csv`                                                  |
| Ring               | `widgets/ring`      | Doorbell snapshot, events, live view (local server on 127.0.0.1:8765)                                                                                                 | `secrets/ring-token.json`, `data/ring/`                                            |
| WHOOP              | `widgets/whoop`     | Recovery, strain, sleep, stress dials + 7-day chart                                                                                                                   | `secrets/whoop-*.json`, `data/whoop/latest.json`                                   |
| Hub / Telegram bot | `hub`               | Plain-language messages routed by Claude to the right widget's tools, `/status` `/restart` `/hue` `/ring` `/usage` `/meal` `/rules`, alerts, hub window from the tray | `data/hub/` (`bot.json` = bot settings), `secrets/telegram.json`                   |

- **Startup:** the shortcut `Startup\WidgetButler.lnk` runs `hub\start-hub.vbs`, which starts `node hub\hub.mjs` hidden. The hub's supervisor then starts every widget and the Ring server.
- **Hub window:** left-click the tray icon. It has three tabs: **Widgets** (run/show/hide), **Bot** (owner, rules, tool switches, alerts, limits, the full system prompt) and **Usage** (AI spend). Win+Shift+W toggles all widgets.
- **AI:** Claude through the hub gateway (`POST /ai/chat`), capped at $1/day, $5/month and $5 total.
- **After a fresh clone:** run `npm install` in `hub\` and in `widgets\ring\`.

Details (layout, data files, restart, verify) are in AGENTS.md under "Legacy v0.1".
