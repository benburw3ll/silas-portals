---
name: weight-widget
description: Retired 2026-11-04. The Weight desktop widget in WidgetButler (daily scale weigh-ins in lbs with Grafana-style panels - current/change stats, daily series with 7-day average, weekly averages, logging heatmap) and its bot tools weight_history / weight_log. Use when changing, debugging or answering questions about the Weight widget or weight-log.csv.
---

# Weight widget (retired)

> **Retired on 2026-11-04.** The new platform's `plugins/weight` replaced this widget (`docs/migration/status.md`, ADR-0012). v0.1's hub keeps it stopped and core no longer bridges `weight_history` and `weight_log`. Rollback is possible until 2026-11-11. The plugin keeps the data in its database only (ADR-0013), so first `cli plugins export weight <Documents>` rebuilds v0.1's files from it; then `cli plugins mode weight shadow`, restart the shell, then `POST /api/widgets/weight/start`. After that, the widget folder is deleted.

You type the morning weigh-in. Four panels show the current value and its changes, the daily series with a 7-day moving average (30d/90d/1y/All), weekly averages over 12 weeks, and a logging-consistency heatmap with a streak. No AI. It's the reference widget for storage and layout; the create-widget template is modelled on it.

General widget conventions are in `.claude/skills/create-widget/SKILL.md`.

## Files
- `widgets/weight/widget.json`: no callers.
- `widgets/weight/weight-widget.ps1`: the window. Storage section: `ReadLog`, `WriteLog`, `AtomicWrite`. Then `SampleRows` (preview data), the panels (`DrawStats`, `DrawTS`, `DrawWeeks`, `DrawHeat`), and the logic (`Refresh`, `Submit`).
- `widgets/weight/tools.mjs`: `weightRows`, `weightHistory`, `weightLog`, and the tools `weight_history` and `weight_log`.

## Data
- `Documents\Weight\weight-log.csv`: `date,weight_lbs,logged_at`, one row per day (the last row for a day wins), with one decimal and `logged_at` in local ISO with offset. Written atomically through `.tmp`, with a `.bak` kept.
- Mirrors: `data\weight-backup\weight-log.csv` and `OneDrive\Weight\weight-log.csv` (only if Documents isn't in OneDrive).
- `data\weight.log`.

## Hub side
- `weight_log` rewrites the whole CSV the way `WriteLog` does (sorted, same header, same decimals, mirrors), then `hooks.reload('weight')`. The widget's `Start-WidgetIpc 'weight' $w {Refresh}` re-reads the file. **Keep the two writers byte-compatible.**
- Both writers enforce 50 to 700 lbs. The hub also refuses future dates.
- `weight_history` defaults to the last 30 days. Over 90 entries it returns weekly averages instead of rows.

## Gotchas
- The widget asks before replacing today's value. The bot tool replaces it and returns `replaced_lbs`.
- Weights are personal data: don't paste real values into commits or logs.

## Check it
1. `node hub\check-widgets.mjs`
2. `powershell -NoProfile -STA -ExecutionPolicy Bypass -File widgets\weight\weight-widget.ps1 -preview` (sample data), then look at `data\weight-preview.png`.
3. Restart: `/api/widgets/weight/restart`. Logs: `data\weight.log`, `data\weight-crash.log`.
4. `POST /api/actions/weight_history` is a safe read. `weight_log` writes the real log, so ask first.
