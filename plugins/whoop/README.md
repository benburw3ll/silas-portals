# WHOOP

Recovery, strain and sleep from WHOOP's developer API v2, ported from v0.1's WHOOP widget (`widgets/whoop`). The layout is v0.1's:

- a status line ("✓ Updated 8 min ago", "Offline: last data …", "Login expired: reconnect");
- three dials:
  - recovery, coloured green from 67 and yellow from 34;
  - day strain, out of 21;
  - sleep performance, with the hours slept;
- a line with HRV, resting heart rate, SpO2 and skin temperature;
- the last 7 days: recovery bars by zone, with the strain line on its own 0–21 axis (`ComboChart`).

There's no stress dial: WHOOP's API v2 has no stress data (#39), and the snapshot's `stress` entry says so for the assistant. The widget uses the Panel family. No AI.

## Modes (ADR-0012)

The manifest `replaces` v0.1's `whoop` widget and its hub action `whoop_data`, so the plugin starts in **shadow** mode.

- **Shadow:** v0.1 still holds WHOOP's refresh token, which changes on every refresh. So this plugin never calls WHOOP: only one side can hold that token.
  - The `whoop.import` job reads v0.1's `data\whoop\latest.json` every 5 minutes, and so do `whoop.data` and `whoop.dashboard` before they answer. An unchanged file (by SHA-256) is skipped. A half-written or odd one is logged by path and kept out.
  - Core refuses the plugin's token writes and sign-ins (`ctx.secrets`, `ctx.loopback`; ADR-0016), so a bug can't take the token from v0.1 either.
  - The widget shows v0.1's data, with Connect and Refresh off.
- **Write,** after the cutover:
  - **Token:** `cli secrets import-legacy --with-whoop-tokens` moves v0.1's tokens into core's secrets (`whoop.tokens`) and renames v0.1's file to `whoop-tokens.json.migrated`. It refuses while v0.1's WHOOP widget isn't stopped through its hub. The client ID and secret (`whoop.client`) come over with the static secrets, without v0.1's redirect URI.
  - **Fetching:** `whoop.fetch` runs every 15 minutes, as v0.1's fetch did. It refreshes the token through `ctx.secrets.rotate` when less than 5 minutes are left, or once after a 401, and builds the snapshot from the API.
  - **Reads:** a read finds the snapshot stale after 15 minutes and fetches first.
  - **Signing in:** `whoop.connect` signs in through core's callback on `http://localhost:8767/callback` (`ctx.loopback`). **That URI must be registered in the WHOOP developer dashboard;** v0.1 registered 8765.
  - **The assistant:** core stops bridging `legacy.whoop_data`, and the assistant answers the WHOOP area from here.
  - **A rollback:** `cli plugins mode whoop shadow`, a shell restart, then v0.1's `widgets\whoop\whoop-login.cmd` to sign v0.1 in again, and start its widget. The `.migrated` file's refresh token stops working after core's first refresh.

## Actions, event and jobs

| Name                         | What                                                                                                                                                                                                       |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `whoop.data {}`              | v0.1's `whoop_data`: `{ ok: true, ...snapshot }`, the snapshot in `latest.json`'s shape and field names (`recovery`, `strain`, `history`, `stress`, `sleep`, or an error with `last_good`). A Claude tool. |
| `whoop.dashboard {}`         | The snapshot, its source (`v0.1` or `core`), the mode, and whether WHOOP is connected. Not a tool.                                                                                                         |
| `whoop.refresh {}`           | Fetches now. Write mode only. Not a tool.                                                                                                                                                                  |
| `whoop.connect {}`           | Opens WHOOP's sign-in page with v0.1's scopes, waits up to 10 minutes for the callback on port 8767, stores the tokens and fetches. Write mode only. Not a tool.                                           |
| `whoop.updated`              | Sent when the snapshot is stored. It carries a time and a status, never a value.                                                                                                                           |
| `whoop.import` (every 5 min) | Shadow only: v0.1's `latest.json`.                                                                                                                                                                         |
| `whoop.fetch` (every 15 min) | Write only: the token, then WHOOP.                                                                                                                                                                         |

## Data and secrets

- `whoop_snapshot`, one row: the latest snapshot as JSON, its source, when it was stored, and the SHA-256 of v0.1's file it came from (shadow mode). It lives in the database only (ADR-0013). WHOOP's data comes from WHOOP again after a rollback, so there's no export.
- The secrets, as `ctx.secrets` names them:
  - `client`: `{ client_id, client_secret }`;
  - `tokens`: v0.1's `whoop-tokens.json` fields.
- Logs carry statuses, HTTP codes and counts, never health values or tokens.

## How it matches v0.1

`server/snapshot.ts` ports `WFetch`, `WHistory` and `WPaged` line for line. That covers:

- the requests and their order: pages of 25, and `nextToken` escaped as `[uri]::EscapeDataString` does;
- each history day keyed by its cycle's own `timezone_offset`, with the later of two cycles on one day winning;
- the 7 days ending on the newest cycle's day;
- naps skipped;
- PowerShell 5.1's `[math]::Round`, which rounds halves to even (12.25 → 12.2, 7.125 h → 7.12).

**The golden tests:**

- `test/golden/make-inputs.ts` writes three synthetic API scenarios.
- `make-golden.ps1` runs v0.1's own `whoop-lib.ps1` on them, with its HTTP call stubbed and every path in a temp folder, and saves the `latest.json` it writes and the requests it sends.
- `server.test.ts` expects the same from the plugin.
- To regenerate (Windows PowerShell):

  ```powershell
  node plugins\whoop\test\golden\make-inputs.ts
  powershell -NoProfile -ExecutionPolicy Bypass -File plugins\whoop\test\golden\make-golden.ps1 typical
  ```

  Then the same for `empty` and `pending`.

## Differences from v0.1

- **`{}` becomes null.** Where v0.1 has no value to round (a cycle still being scored, a missing recovery), PowerShell's `$(if …)` yields nothing, and `ConvertTo-Json` writes `{}`. The plugin writes `null`, and imports v0.1's `{}` as `null`.
- **`updated_at`** is UTC ISO; v0.1 wrote local time with an offset.
- **Error text:** an error snapshot's `error` is the plugin's own short message ("WHOOP answered 503 for /v2/recovery"), never a response body.
- **The callback port** is 8767, always; v0.1 took it from its config's redirect URI.
- **Refreshes:** a fetch refreshes the token at most once, where v0.1 could refresh again on a second 401 in the same fetch.
- **Dropped:** the login dialog's paste-the-URL fallback, and the "Open folder" menu item.
- **The middle zone** is the Panel family's warn colour (orange); v0.1 drew it yellow. The dial still says "yellow", WHOOP's name for it.
