---
name: physique-widget
description: The Physique desktop widget in WidgetButler (progress photo check-ins, an AI "Judge me" vision review with scores, and an inspiration board). Use when changing, debugging or answering questions about the Physique widget, checkins.json, its photos and inspiration folders, physique-ai.ps1, or the physique_checkins bot tool.
---

# Physique widget

Photo check-ins over time. "Judge me" sends the check-in photos (and optional inspiration references) to Claude vision and stores scores and notes per category. It also keeps an inspiration board and side-by-side compare. Photos and check-ins are private: never commit, print or upload them anywhere except through the hub gateway.

General widget conventions are in `.claude/skills/create-widget/SKILL.md`.

**Being ported (M6):** `plugins/physique` runs in shadow mode beside this widget, mirroring `Documents\Physique` read-only; see its README. Until its cutover, this widget still owns the folder.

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
