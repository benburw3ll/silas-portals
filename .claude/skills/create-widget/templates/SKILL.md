---
name: __KEY__-widget
description: The __NAME__ desktop widget in WidgetButler (<what it shows and does>). Use when changing, debugging or answering questions about the __NAME__ widget, its data files, its AI features or its Telegram bot tools.
---

# __NAME__ widget

<One paragraph: what it shows, where its data comes from, what the owner does with it.>

General widget conventions (paths, palette, IPC, preview, data rules) are in `.claude/skills/create-widget/SKILL.md`.

## Files
- `widgets/__KEY__/widget.json`: manifest (name, order, entry, about, callers).
- `widgets/__KEY__/__KEY__-widget.ps1`: the WPF window.
- `widgets/__KEY__/tools.mjs`: the bot's tools: <tool names>.

## Data
- <each file it reads or writes, under data\ (`$WH_DATA`), Documents (`$WH_DOCS`) or secrets\ (`$WH_SECRETS`), with its format>

## Hub side
- <tools and what they do; whether writes go to the files and then `hooks.reload`, or through the widget>

## Gotchas
- <things that look wrong but are deliberate, things that must stay in sync>

## Check it
1. `node hub\check-widgets.mjs`
2. `powershell -NoProfile -STA -ExecutionPolicy Bypass -File widgets\__KEY__\__KEY__-widget.ps1 -preview`, then look at `data\__KEY__-preview.png`.
3. Restart it through the hub (`/api/widgets/__KEY__/restart`), then check `data\__KEY__.log` and `data\__KEY__-crash.log`.
