# WidgetButler

All of Benny's desktop widgets, the hub (Telegram bot + alerts + AI Q&A) and shared libraries in one repo.

| Widget | Folder | Startup shortcut | What it shows | Data |
|---|---|---|---|---|
| Usage | `widgets/usage` | UsageWidget.lnk | Codex limits, Claude API spend vs. the AI caps | hub `GET /ai/usage` (`data/ai-usage.jsonl`) |
| Gratitude | `widgets/gratitude` | GratitudeWidget.lnk | Daily gratitude prompts + AI reflection | `Documents/Gratitude`, `data/gratitude-prompts.json`, `data/reflection-cache.json` |
| Physique | `widgets/physique` | PhysiqueWidget.lnk | Photo check-ins, AI "Judge me", inspiration | `Documents/Physique` |
| Hue | `widgets/hue` | HueWidget.lnk | Rooms, colour picker, AI mood, on-for time | Hue bridge, `secrets/hue.json`, `data/hub/hue-onsince.json` |
| Meal plan & split | `widgets/meal` | MealWidget.lnk | Meals/supplements/pins, split, End day, AI edit/ask | `data/meal-plan.json`, `data/meal-tracker.json` |
| Weight | `widgets/weight` | WeightWidget.lnk | Daily weigh-in, 4 Grafana-style panels | `Documents/Weight/weight-log.csv` |
| Ring | `widgets/ring` | RingWidget.lnk + RingServer.lnk | Doorbell snapshot, events, live view (local server on 127.0.0.1:8765) | `secrets/ring-token.json`, `data/ring/` |
| WHOOP | `widgets/whoop` | WhoopWidget.lnk | Recovery, strain, sleep, stress dials + 7-day chart | `secrets/whoop-*.json`, `data/whoop/latest.json` |
| Hub / Telegram bot | `hub` | WidgetButler.lnk | Plain-language messages routed by Claude to the right widget's tools (lights, weight, meals, WHOOP, gratitude, Ring...), /status /restart /hue /ring /usage /meal /rules, alerts on 127.0.0.1:8766, hub window from the tray | `data/hub/` (`bot.json` = bot settings), `secrets/telegram.json` |

## Layout
- `widgets/<key>/` - one folder per widget: `widget.json` (manifest the hub reads), the PowerShell UI `<key>-widget.ps1`, its AI helper scripts, and `tools.mjs` (what the Telegram bot can do with it)
- `hub/` - Node hub (`hub.mjs`, `bot.mjs`, `registry.mjs` that loads the widgets, AI gateway), started hidden by `start-hub.vbs`. `node hub/check-widgets.mjs` checks every widget is wired in
- `.claude/skills/` - `create-widget` (add a widget) and a `<key>-widget` skill per widget
- `shared/` - `paths.ps1` / `paths.mjs` (all locations), `hub-client.ps1`, `layout-lib.ps1`, `lock-lib.ps1`
- `data/` - runtime JSON/CSV/jsonl and logs (git-ignored)
- `secrets/` - API keys and tokens, locked to Ben's account (git-ignored)
- `archive/` - old `.bak` versions and preview images (git-ignored)
- `docs/ARCHITECTURE.md` - where this is heading

All paths come from `shared/paths.ps1` (PowerShell) and `shared/paths.mjs` (Node). Change locations there.

## WidgetButler runtime (Phase 1-2)
- Startup: one shortcut `Startup\WidgetButler.lnk` -> `hub\start-hub.vbs` -> `node hub\hub.mjs` (hidden). Old per-widget shortcuts are in `archive\startup\` and renamed `*.lnk.disabled` in the Startup folder (rollback: delete WidgetButler.lnk, remove `.disabled`).
- `hub\hub.mjs`: hosts the Telegram bot, supervisor (auto-restart with backoff), local API on 127.0.0.1:8766 (Bearer tokens per caller in `secrets\hub-tokens.json`), and the hub UI at http://127.0.0.1:8766/.
- Hub window: left-click the tray icon. Tabs: **Widgets** (run/show/hide), **Bot** (who it works for, your rules, the built-in rules, which tools it may use per widget, alerts, limits, and the full system prompt), **Usage** (AI spend). Bot settings live in `data\hub\bot.json` (`hub\rules.mjs`). In Telegram, "from now on ..." teaches the bot a rule and `/rules` lists them.
- Widgets expose a named pipe `\\.\pipe\widgetbutler-<name>` (`shared\widget-ipc.ps1`): show/hide/toggle/reload/ping. Hidden = transparent + click-through; still running.
- AI: Claude (`claude-sonnet-5-5`, Anthropic API). All calls go through `POST /ai/chat` (`hub\ai\gateway.mjs`, config `hub\ai-config.json`: $1/day, $5/month, $5 total, warn at 80%). Key in `secrets\anthropic.key`. PowerShell helpers use `Invoke-AiChat` (`shared\hub-client.ps1`); if the hub is down, AI features are unavailable. After a fresh clone run `npm install` in `hub\`.
- Tray: `hub\tray` (C# WinForms + WebView2 for the hub window). Build: `dotnet publish hub\tray -c Release -o hub\tray\bin`. Left-click opens the hub window; Win+Shift+W toggles all widgets.
