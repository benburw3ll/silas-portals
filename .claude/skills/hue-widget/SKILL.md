---
name: hue-widget
description: Retired 2026-11-04. The Hue smart-lights desktop widget in WidgetButler (rooms, colour picker, scenes, AI "mood" lighting, on-for timers) and the hub's Hue code (hue_status / hue_set / hue_mood bot tools, /hue command, "room has been on for N hours" Telegram alerts). Use when changing, debugging or answering questions about the Hue widget, the Hue bridge, hue-ai.ps1 or the Hue alerts.
---

# Hue widget (retired)

> **Retired on 2026-11-04.** The new platform's `plugins/hue` replaced this widget and the hub's Hue code (`docs/migration/status.md`, ADR-0012); core's `hue.onTooLong` alert (ADR-0015) replaced `hueTick`'s, whose `alerts.hue_on_hours` is now 0. v0.1's hub keeps the widget stopped and core no longer bridges `hue_status`, `hue_set` and `hue_mood`. Rollback is possible until 2026-11-11: `cli plugins mode hue shadow`, restart the shell, set `hue_on_hours` back to 3 (`PUT /api/bot`), then `POST /api/widgets/hue/start`. After that, the widget folder is deleted.

Controls Philips Hue lights through the local bridge: rooms with on/off and brightness, a colour picker, scenes, and an AI box that turns a description ("cozy movie night") into per-light colours. Each room shows how long it has been on. The hub also watches the lights and asks over Telegram whether to turn off a room that has been on too long.

General widget conventions are in `.claude/skills/create-widget/SKILL.md`.

## Files
- `widgets/hue/widget.json`: callers `["hue"]`.
- `widgets/hue/hue-widget.ps1`: the window. It talks to the bridge over **HTTPS**, using the bridge's self-signed certificate (`HueCert`, pinned to the bridge IP). It has an async request engine (`Run`/`Put`), colour conversion (`XyRgb`, `HsRgb`, `Gam`), the picker (`Pk*` functions) and `Apply` (render state, including on-for times).
- `widgets/hue/hue-ai.ps1`: description → light states. Arguments: bridge base URL, prompt, (unused), allowed lights. It applies the states and returns `{ ok, n, skipped, summary }`. The last run is saved to `data\hue-ai-last.json`.
- `widgets/hue/tools.mjs`: `hue()` (the bridge API over **HTTP**), `hHue` (the `/hue` command), and the tools `hue_status`, `hue_set` (verifies by reading the state back) and `hue_mood` (runs `hue-ai.ps1` through `runPs`).
- In `hub/bot.mjs`: `hueTick` (every 2 minutes) and `hueCallback` (the Telegram buttons `hoff:`, `hsnz:`, `hkeep:`) for the on-for alerts.

## Data
- `secrets\hue.json`: `{ bridge, username }` (the username is the bridge API key). Never log it; `scrub()` redacts it from errors.
- `data\hub\hue-onsince.json`: written by the hub's `hueTick`. For each room and light, `since`, plus alert state: `alerted`, `snoozeUntil`, `keep`, `msgId`. The widget reads it for the on-for display.
- Alert settings are in the Bot tab (`data\hub\bot.json` → `alerts.hue_on_hours`, `alerts.hue_snooze_min`).

## Gotchas
- Widget = HTTPS with cert pinning; hub = plain HTTP to the same bridge. Both work, so don't "fix" one to match the other without testing against the bridge.
- `keep` on a room lasts until the room is seen fully off; then the entry is dropped and the timer restarts the next time it's on.
- Scenes apply to rooms (groups), not single lights. Target `all` / group `0` means every light.
- `-pickerPreview` renders the colour picker to `data\hue-picker-preview.png`.

## Check it
1. `node hub\check-widgets.mjs`
2. `powershell -NoProfile -STA -ExecutionPolicy Bypass -File widgets\hue\hue-widget.ps1 -preview`, then look at `data\hue-preview.png`.
3. Restart: `/api/widgets/hue/restart`. Logs: `data\hue-widget.log`, `data\hue-crash.log`, and `hueTick` lines in `data\hub\bot.log`.
4. These change real lights in the house, so ask before running them: `POST /api/actions/hue_status` (read-only, safe), `hue_set` and `hue_mood`.
