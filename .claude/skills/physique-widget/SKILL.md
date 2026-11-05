---
name: physique-widget
description: Retired 2026-11-04. The Physique desktop widget in WidgetButler (progress photo check-ins, an AI "Judge me" vision review with scores, and an inspiration board). Use when changing, debugging or answering questions about the Physique widget, checkins.json, its photos and inspiration folders, physique-ai.ps1, or the physique_checkins bot tool.
---

# Physique widget (retired)

> **Retired on 2026-11-04.** The new platform's `plugins/physique` replaced this widget (`docs/migration/status.md`, its README). Its check-ins and inspiration live in core's database, and its images in the data home's `blobs\physique\` (ADR-0013, ADR-0016). `Documents\Physique` is no longer written unless the owner sets an export folder. "Judge me" asks for consent first. v0.1's hub keeps the widget stopped, and core no longer bridges `physique_checkins`. Rollback is possible until 2026-11-11: `cli plugins export physique <Documents>` first (it rebuilds v0.1's folder from the database and blobs), then `cli plugins mode physique shadow`, restart the shell, then `POST /api/widgets/physique/start`. After that, the widget folder is deleted.

Photo check-ins over time. "Judge me" sends the check-in photos (and optional inspiration references) to Claude vision and stores scores and notes per category. It also keeps an inspiration board and side-by-side compare. Photos and check-ins are private: never commit, print or upload them anywhere except through the hub gateway.

General widget conventions are in `.claude/skills/create-widget/SKILL.md`.

## Files
- `widgets/physique/widget.json`: callers `["physique"]`.
- `widgets/physique/physique-widget.ps1`: the window. `LoadData`/`SaveData`/`SaveCheckin` handle storage. `StartJudge`/`FinishJudge` run the AI. Then the inspiration functions (`AddInspiration`, `SaveInspoFiles`, `RemoveInspo`) and compare (`GetCompare`/`SetCompare`).
- `widgets/physique/physique-ai.ps1`: the vision call (`image_url` parts, so the gateway uses its `vision` task settings).
- `widgets/physique/tools.mjs`: `physique_checkins`, read-only. It returns photo counts, never the photos.

## Data
All under `Documents\Physique\` unless noted:
- `checkins.json`: an array of check-ins (date, weight, notes, status, scores per category, photos).
- `photos\`: the check-in photos. `inspiration\` and `inspiration\archive\` hold the inspiration images, listed in `inspiration.json`.
- `settings.json`: widget settings.
- `data\physique\default-focus.txt`: optional, one focus area per line; it replaces the default focus list.
- `data\physique.log`.
- Categories (`$CATS` in the widget): Shoulders/arms, Chest, Back width, Midsection, Grooming, Overall.

## Gotchas
- `-dataRoot <dir>` points everything at a test folder. `-judgeTest <photo>` runs a judge on a copied photo, and with `$env:PHYS_TEST_INSPO` it adds inspiration files first. `-pasteTest` tests pasting. All of these need `-dataRoot`, so they never touch the real folder. `-judgeTest` spends real AI money.
- A vision call is the most expensive AI call in the app. Keep the image count and size down if you touch it.

## Check it
1. `node hub\check-widgets.mjs`
2. `powershell -NoProfile -STA -ExecutionPolicy Bypass -File widgets\physique\physique-widget.ps1 -preview`, then look at `data\physique-preview.png`.
3. Restart: `/api/widgets/physique/restart`. Logs: `data\physique.log`, `data\physique-crash.log`.
