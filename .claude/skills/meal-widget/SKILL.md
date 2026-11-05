---
name: meal-widget
description: Retired 2026-11-04. The Meal plan & split desktop widget in WidgetButler (the coach's meal plan as a daily checklist with supplement/medication pins, End day, streaks, AI plan import from PDF, AI plan edits and AI adherence questions) and its hub tools (meal_today, meal_plan, meal_check, meal_edit_plan, meal_end_day, meal_ask, /meal /check /endday /plan). Use when changing, debugging or answering questions about the Meal widget or its files.
---

# Meal widget (retired)

> **Retired on 2026-11-04.** The new platform's `plugins/meal` replaced this widget and its hub tools (`docs/migration/status.md`, ADR-0012). v0.1's hub keeps it stopped, core no longer bridges the six `meal_*` tools, and nothing uses `data\meal-cmds`. Rollback is possible until 2026-11-11. The plugin keeps the data in its database only (ADR-0013), so first `cli plugins export meal <folder>` rebuilds v0.1's three files from it; copy them into v0.1's `data\`, then `cli plugins mode meal shadow`, restart the shell, then `POST /api/widgets/meal/start`. After that, the widget folder is deleted.

The coach's meal plan as a checklist for the meal day in progress: meal groups with foods and amounts, the training split, and pinned items (supplements, medication) on their own schedules. "End day" logs the day (perfect or not, streak) and moves on. AI can import a plan from the coach's PDF, edit the plan from a plain-language request, and answer adherence questions over the history.

General widget conventions are in `.claude/skills/create-widget/SKILL.md`.

## Files
- `widgets/meal/widget.json`: callers `["meal"]`.
- `widgets/meal/meal-widget.ps1`: the window. `Load-Plan`/`Load-State`/`Save-State`, `ItemsFor`/`PinsFor`/`AllFor` (what's on a given day), `End-Day`, `Streak`, `Remap-Checks` (keeps ticks after a plan edit), `Import-Pdf`, `Start-Edit`, `Open-Ask`, and the command-file loop (`Write-Reply`, the 700 ms timer).
- `widgets/meal/meal-ai.ps1`: PDF → plan. It renders the pages with `Windows.Data.Pdf`, sends them to Claude and backs up the old plan to `meal-plan.json.<timestamp>.bak`.
- `widgets/meal/meal-edit.ps1`: a plain-language plan edit.
- `widgets/meal/meal-ask.ps1`: adherence Q&A over `meal-history.jsonl` and the plan.
- `widgets/meal/tools.mjs`: `mealDay()`, `hMeal` (`/meal`), `mealCmd()` and the six `meal_*` tools.

## Data
All in `data\`:
- `meal-plan.json`: `{ groups: [{ name, items }], split, pins: [{ name, days? | everyDays + start }] }`.
- `meal-tracker.json`: `{ week, cur, checks: { "Day|Group|Item": true }, times, perfect: { "YYYY-MM-DD": bool } }`. `cur` is the meal day in progress (Mon..Sun).
- `meal-history.jsonl`: one line per ended day.
- `meal-cmds\`: the command mailbox (below).
- `meal.log`.

## Hub side
- **Reads** (`meal_today`, `meal_plan`) read the JSON directly. `mealDay()` mirrors `PinsFor`/`ItemsFor`, so **if pin scheduling changes in the widget, change `mealDay()` too.**
- **Writes go through the running widget**, never straight to the files: `mealCmd(cmd, text)` drops `data\meal-cmds\<id>.cmd.json` (`check` / `edit` / `endday`). The id is `tg<ms>-<uuid>` and the file is written with `wx`, so parallel calls (core's assistant runs tool calls together) never share or overwrite a command file. The widget picks it up within 700 ms, does it on its own state, and writes `<id>.result.json` (`{ ok, summary | err }`). The hub waits up to 90 s. If the widget isn't running, the tool says so.
- `meal_ask` runs `meal-ask.ps1` through `runPs`.

## Gotchas
- The meal day is `tracker.cur`, which only moves on End day. It is not the calendar weekday. A late-night "what's left today" is about `cur`.
- This widget has no layout-lib or lock-lib (no saved position, no pin button). `check-widgets` warns about it on purpose. Adding them is a UI change to discuss first.
- An edit is single-flight: a second edit while one is running gets "Busy with another edit".

## Check it
1. `node hub\check-widgets.mjs`
2. `powershell -NoProfile -STA -ExecutionPolicy Bypass -File widgets\meal\meal-widget.ps1 -preview`, then look at `data\meal-preview.png`.
3. Restart: `/api/widgets/meal/restart`. Logs: `data\meal.log`, `data\meal-crash.log`.
4. `POST /api/actions/meal_today` is a safe read. `meal_check`, `meal_end_day` and `meal_edit_plan` change real data, so ask first.
