# Migration status

Which system owns what. Update this in the same PR that changes a status. Rules: [ADR-0002](../adr/0002-strangler-migration.md). Checklist: [cutover-template.md](cutover-template.md).

**Statuses**

- **Legacy:** only v0.1.
- **Building:** a plugin is in progress.
- **Shadow:** the new plugin runs read-only from re-imports, with a parity report.
- **Cut over:** the new plugin owns it. Rollback is possible until the date given.
- **Retired:** the legacy code is deleted.

## Plugins

| v0.1 widget | Plugin      | Milestone | Status | Single-owner resources at cutover                       | Notes                                                                                                                                                                                                                                                                                                                                                                       |
| ----------- | ----------- | --------- | ------ | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| usage       | `usage`     | M2        | Shadow | none                                                    | Read-only beside v0.1. Its shadow run on the real data home started 2026-11-03, in the shell installed in `%LOCALAPPDATA%\Programs\WidgetButler`, with `legacyRoot` in the home's `config.json`. Matched v0.1's `-test` by hand on 2026-11-02 and 2026-11-03, except the API %, which v0.1 rounds to a whole number by mistake. Cutover with autostart (M2.7) after 3+ days |
| weight      | `weight`    | M4        | Legacy | `Documents\Weight\weight-log.csv` writer                | Export the CSV after cutover                                                                                                                                                                                                                                                                                                                                                |
| gratitude   | `gratitude` | M4        | Legacy | `Documents\Gratitude` writer                            | Reflection gets a bounded summary, not the full history                                                                                                                                                                                                                                                                                                                     |
| hue         | `hue`       | M5        | Legacy | Hue "on too long" alert and its Telegram buttons        | The bridge can be shared; consider the v2 API                                                                                                                                                                                                                                                                                                                               |
| meal        | `meal`      | M5        | Legacy | `data\meal-cmds` IPC, `meal-plan.json` writer           | Items get stable ids                                                                                                                                                                                                                                                                                                                                                        |
| whoop       | `whoop`     | M6        | Legacy | WHOOP refresh token (rotates), OAuth callback port 8767 | Move the token at cutover                                                                                                                                                                                                                                                                                                                                                   |
| physique    | `physique`  | M6        | Legacy | `Documents\Physique` writer                             | Consent screen before photos go to the AI                                                                                                                                                                                                                                                                                                                                   |
| ring        | `ring`      | M7        | Legacy | Ring refresh token (rotates), port 8765                 | WebRTC live view; drop ffmpeg-for-homebridge                                                                                                                                                                                                                                                                                                                                |

## Platform pieces

| Piece                         | Milestone                        | Status | Notes                                                                    |
| ----------------------------- | -------------------------------- | ------ | ------------------------------------------------------------------------ |
| Assistant + Telegram poller   | M3                               | Legacy | Only one `getUpdates` poller can run                                     |
| AI gateway and cost ledger    | M1 bridge, M8 SQLite             | Legacy | Shared `data/ai-usage.jsonl` until the last AI-calling widget is retired |
| Tray + hub window             | M2 new shell, M8 retire C# tray  | Legacy | Two tray icons during the migration                                      |
| Supervisor + Startup shortcut | M8                               | Legacy | The new shell uses its own autostart from M2.7                           |
| Hotkey Win+Shift+W            | M8                               | Legacy | The new shell uses Ctrl+Alt+Shift+W until then                           |
| Widget layout                 | M2.5, each widget at its cutover | Legacy | `cli layout import-legacy <widget>` brings its place and lock over       |
