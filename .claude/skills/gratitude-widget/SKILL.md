---
name: gratitude-widget
description: Retired 2026-11-04. The Gratitude journal desktop widget in WidgetButler (three entries a day with AI-written prompts, plus an AI "Reflect on my journey" summary). Use when changing, debugging or answering questions about the Gratitude widget, its markdown/CSV journal files, gratitude-prompts or reflection AI, or the gratitude_entries / gratitude_add bot tools.
---

# Gratitude widget (retired)

> **Retired on 2026-11-04.** The new platform's `plugins/gratitude` replaced this widget (`docs/migration/status.md`, ADR-0012). v0.1's hub keeps it stopped and core no longer bridges `gratitude_entries` and `gratitude_add`. Rollback is possible until 2026-11-11. The plugin keeps the data in its database only (ADR-0013), so first `cli plugins export gratitude <Documents>` rebuilds v0.1's files from it; then `cli plugins mode gratitude shadow`, restart the shell, then `POST /api/widgets/gratitude/start`. After that, the widget folder is deleted.

A daily journal with three slots. Each day's three prompts are written by AI, and a "Reflect on my journey" button produces an AI reflection over past entries. The bot can read entries and add one ("grateful for a slow morning"). The entries are deeply personal: never print them in logs, test output or commits.

General widget conventions are in `.claude/skills/create-widget/SKILL.md`.

## Files
- `widgets/gratitude/widget.json`: callers `["gratitude", "reflection"]` (two tokens, so the prompts and reflections show as separate spend lines).
- `widgets/gratitude/gratitude-widget.ps1`: the window. Storage section at the top: `SaveEntry`, `ReadDay`, `Mirror`, `Stats`. `Prompts`/`ApplyPrompts` handle the daily prompts. `StartReflect`/`ShowReflection` handle the reflection.
- `widgets/gratitude/gratitude-ai.ps1`: writes 3 prompts for a day, avoiding the last 30 days' prompts.
- `widgets/gratitude/reflection-ai.ps1`: the reflection over the CSV history.
- `widgets/gratitude/tools.mjs`: `gratitude_entries` (read a range plus the latest reflection) and `gratitude_add` (write).

## Data
- `Documents\Gratitude\gratitude-<year>.md`: `# Gratitude <year>`, then per day `## YYYY-MM-DD Ddd` and lines `1. text`, `2. ...`, `3. ...`. A rewrite of a slot appends a new line, `n. (correction) text`; the latest one wins.
- `Documents\Gratitude\gratitude-all.csv`: `date,number,text,saved_at`, append-only, with the same `(correction) ` prefix.
- Mirrors of both files: `data\gratitude-backup\` and `OneDrive\Gratitude\` (only if Documents isn't already in OneDrive).
- `data\gratitude-prompts.json`: `{ days: { "YYYY-MM-DD": [3 prompts] } }`, last 30 days.
- `data\reflection-cache.json`: `{ date, saved_at, count, reflection }`.
- `data\gratitude.log`.

## Hub side
- `gratitude_add` writes the md and CSV in exactly `SaveEntry`'s format, mirrors them, then `hooks.reload('gratitude')` makes the widget re-read. **If you change the file format in the widget, change `tools.mjs` the same way**, and the other way round.
- The day is US Central (`dayCT`), the same timezone the widget uses (`Today`).

## Gotchas
- `-dataRoot <dir>` points all storage at a test folder (`<dir>\Gratitude`, `<dir>\backup`, `<dir>\onedrive`) and skips AI prompts. Use it for any test that saves entries, never the real Documents folder.
- Other switches: `-preview` (PNG), `-selftest <text>` (types and saves into slot 1, so use it with `-dataRoot`), `-harness`, `-reflectPreview`.
- The AI scripts run in background runspaces; results come back through timers polling every 300 ms.

## Check it
1. `node hub\check-widgets.mjs`
2. `powershell -NoProfile -STA -ExecutionPolicy Bypass -File widgets\gratitude\gratitude-widget.ps1 -preview`, then look at `data\gratitude-preview.png`.
3. Restart: `/api/widgets/gratitude/restart`. Logs: `data\gratitude.log`, `data\gratitude-crash.log`.
