---
name: ring-widget
description: Retired 2026-11-05. The Ring doorbell desktop widget in WidgetButler and its local Ring server (Node, 127.0.0.1:8765, ring-client-api) - snapshots, event history, live view, clips - plus the hub's Ring code (ring_events / ring_snapshot bot tools, /ring command, doorbell/person/motion and server-down Telegram alerts). Use when changing, debugging or answering questions about the Ring widget, the Ring server, Ring login/tokens or Ring alerts.
---

# Ring widget (retired)

> **Retired on 2026-11-05.** The new platform's `plugins/ring` replaced this widget, its Ring server and the hub's Ring code (`docs/migration/status.md`, its README, ADR-0017). Core holds Ring's token (`ring.token`, rotated by core) and runs the Ring client itself; live view is WebRTC in the widget, so ffmpeg is no longer used. v0.1's `secrets\ring-token.json` was renamed `.migrated`, its hub keeps `ring` and `ringserver` stopped and its four Ring alerts off, and core answers `/ring`, `ring_events` and `ring_snapshot`. Rollback is possible until 2026-11-12: `cli plugins mode ring shadow`, restart the shell, `cli secrets export-legacy --ring-token` (writes core's current token back, so no new 2FA sign-in), then start `ringserver` and `ring` through the hub and switch v0.1's Ring alerts back on. After that, the widget folder is deleted.

The only widget with a daemon. `ring-widget.ps1` is the window (latest snapshot, recent events, opens live view). `server.mjs` is a small local server that holds the Ring session and serves cameras, history, snapshots, live video and clips on 127.0.0.1:8765. The widget, the hub's tools and the hub's doorbell alerts all go through that server.

General widget conventions are in `.claude/skills/create-widget/SKILL.md`.

## Files
- `widgets/ring/widget.json`: no callers. `daemons: [{ key: "ringserver", name: "Ring server", entry: "server.mjs" }]`, so the supervisor runs it with Node and gives it no show/hide.
- `widgets/ring/ring-widget.ps1`: the window. A runspace pool (`Run`) runs the HTTP calls. `Refresh` (every 30 s) asks for the server's cached snapshot and the history, and skips the snapshot while the hub has the widget hidden; the right-click Refresh forces a fresh snapshot. `SetSnap` and `Hist` render; the caption shows when the photo was taken (`x-snapshot-time`). `OpenApp` opens live view in an Edge app window with its own profile in `data\ring\edge-profile`.
- `widgets/ring/server.mjs`: the endpoints are `/api/health`, `/api/cameras`, `/api/history/:id?limit=`, `/api/snapshot/:id[?force=1]` (with an `x-snapshot-time` header: when the photo was taken), `/api/live/...` and `/api/clip/...`. It caches snapshots: a battery camera gets a fresh one at most once an hour, counted from the last try so failures back off too, and a wired one every 25 s; `?force=1` always asks for a fresh one. It re-reads the camera list from Ring's cloud every 5 minutes, so `battery` in `/api/cameras` stays current. It shares one live session per camera.
- `widgets/ring/token-store.mjs`: `getApi()`, which saves rotated refresh tokens. `login.mjs` and `ring-login.cmd` do the one-time sign-in (2FA prompt in a console).
- `widgets/ring/package.json` and its own `node_modules` (`ring-client-api`): run `npm install` in `widgets\ring` after a fresh clone.
- `widgets/ring/tools.mjs`: `RING`, `ringJson`, `hRingSnap`, `hRingEvents` (also used by `/ring` and the alerts) and the tools `ring_events` and `ring_snapshot` (the latter sends the photo with `hooks.send`).
- In `hub/bot.mjs`: `watchRing` (every minute) handles "server down/up" alerts and new ding/motion events, sending a fresh snapshot with each. Seen event ids are kept in `data\hub\config.json` → `seenRing`.

## Data
- `secrets\ring-token.json`: the refresh token. It rotates automatically; never print it (the server log masks long tokens).
- `data\ring\config.json`: `{ ffmpeg: <path> }`, needed for live view and clips.
- `data\ring\server.log`, `data\ring\widget.log`.
- Alert switches are in the Bot tab: `ring_ding`, `ring_person`, `ring_motion`, `ring_server_down`.

## Gotchas
- A battery camera wakes up for every fresh snapshot (`?force=1`, or the cache running out). Before the fix in Nov 2026 the widget asked for one every 30 s, even while hidden: about 2,900 a day. Keep fresh snapshots on demand: the Refresh menu, `/ring snap new`, the 🔄 button, `ring_snapshot`, and one per alert. Don't poll with `?force=1`. Watch the battery with `irm http://127.0.0.1:8765/api/cameras` (`battery`).
- Port 8765 is the Ring server. Nothing else may use it (the WHOOP OAuth callback moved off it).
- The server answers 403 unless the `Host` header is `127.0.0.1:8765` or `localhost:8765` (a DNS-rebinding guard; it has no tokens). Call it by one of those names.
- If the server is down, the widget, `/ring`, both tools and the alerts all fail together. Check `/api/health` first.
- Restart the server alone with `/api/widgets/ringserver/restart`.

## Check it
1. `node hub\check-widgets.mjs`
2. `irm http://127.0.0.1:8765/api/health`, then `irm http://127.0.0.1:8765/api/cameras`.
3. `powershell -NoProfile -STA -ExecutionPolicy Bypass -File widgets\ring\ring-widget.ps1 -preview`, then look at `data\ring-preview.png`.
4. Restart: `/api/widgets/ring/restart`, `/api/widgets/ringserver/restart`. Logs: `data\ring\*.log`, `data\ring-crash.log`.
