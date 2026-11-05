---
name: whoop-widget
description: Retired 2026-11-04. The WHOOP desktop widget in WidgetButler (recovery, strain and sleep dials plus a 7-day chart, fetched from the WHOOP developer API v2 with OAuth) and its whoop_data bot tool. Use when changing, debugging or answering questions about the WHOOP widget, its login and tokens, the fetch script whoop-fetch.ps1 or data\whoop\latest.json.
---

# WHOOP widget (retired)

> **Retired on 2026-11-04.** The new platform's `plugins/whoop` replaced this widget (`docs/migration/status.md`, its README, ADR-0016). Core holds the WHOOP tokens (`whoop.tokens`, refreshed by core) and signs in through its callback on 8767; v0.1's `secretswhoop-tokens.json` was renamed `.migrated`, and its refresh token stops working after core's first refresh. v0.1's hub keeps the widget stopped, and core no longer bridges `whoop_data`. Rollback is possible until 2026-11-11: `cli plugins mode whoop shadow`, restart the shell, run `whoop-login.cmd` to sign v0.1 in again (it still uses the registered 8765 callback), then `POST /api/widgets/whoop/start`. After that, the widget folder is deleted.

Three dials (recovery, strain, sleep) and a 7-day history chart. The widget never calls WHOOP on its UI thread. Every 15 minutes it starts `whoop-fetch.ps1` as a separate hidden process, which refreshes the token if needed, pulls cycles, recovery and sleep, and writes one snapshot file. The widget re-renders when that file changes.

General widget conventions are in `.claude/skills/create-widget/SKILL.md`.

## Files
- `widgets/whoop/widget.json`: callers `["whoop"]`. That token is reserved; nothing in the widget calls AI yet.
- `widgets/whoop/whoop-widget.ps1`: the window. `Render` reads `latest.json`; `Dial`/`SetDial`, `DrawHist`; `StartFetch` launches the fetch.
- `widgets/whoop/whoop-lib.ps1`: shared helpers. `WhoopGet` retries once after a token refresh on 401. Also `WPaged`, `WHistory` (the last 9 days of cycles + recovery) and `WFetch` (the whole snapshot). Tokens are saved with `WSaveTokens`, which keeps the old refresh token if WHOOP doesn't send a new one.
- `widgets/whoop/whoop-fetch.ps1`: one refresh (`-print` prints the status).
- `widgets/whoop/whoop-login.ps1` and `whoop-login.cmd`: the one-time OAuth login. It listens on the port from `redirect_uri` (or `callback_port`) in `whoop-config.json` and opens the browser.
- `widgets/whoop/tools.mjs`: `whoop_data`, which returns `latest.json` as is.

## Data
- `secrets\whoop-config.json`: `client_id`, `client_secret`, `redirect_uri` / `callback_port`.
- `secrets\whoop-tokens.json`: `access_token`, `refresh_token`, `expires_at`, `scope`, `saved_at`.
- `data\whoop\latest.json`: the snapshot (latest recovery %, HRV, RHR, strain, sleep, 7-day history). Its `stress` entry is always `available: false` with a note, so the bot can say why it has no stress data.
- `data\whoop\whoop.log`.

## Gotchas
- The OAuth callback must not use port 8765 (Ring server). The planned callback is `http://localhost:8767/callback`, and it must also be registered in the WHOOP developer dashboard.
- With no tokens the widget shows a "connect" state and fetches as soon as the tokens file appears.
- No stress. WHOOP's developer API v2 has no stress or Stress Monitor endpoint, field or scope (data types: cycle, recovery, sleep, workout, user; checked 2026-11-03), so the widget has no stress dial. Don't add one back unless WHOOP adds it to the API.
- The hub never calls WHOOP itself. A stale `latest.json` means the fetch is failing, so look in `whoop.log`.

## Check it
1. `node hub\check-widgets.mjs`
2. `powershell -NoProfile -ExecutionPolicy Bypass -File widgets\whoop\whoop-fetch.ps1 -print` (a real API call, cheap).
3. `powershell -NoProfile -STA -ExecutionPolicy Bypass -File widgets\whoop\whoop-widget.ps1 -preview`, then look at `archive\whoop-widget\whoop-preview.png`.
4. Restart: `/api/widgets/whoop/restart`. Logs: `data\whoop\whoop.log`, `data\whoop-crash.log`.
