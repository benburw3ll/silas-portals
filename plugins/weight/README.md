# Weight

Daily scale weigh-ins, ported from v0.1's weight widget (`widgets/weight`). It has the same four panels:

- the current weight and its changes over 7 days, 30 days and since the start;
- the daily series with a trailing 7-day average, over 30d, 90d, 1y or All;
- weekly averages over 12 weeks;
- a 12-week logging heatmap with the streak.

It uses the Panel family. No AI.

## Modes (ADR-0012)

The manifest `replaces` v0.1's `weight` widget and its hub actions `weight_history` and `weight_log`, so the plugin starts in **shadow** mode.

- **Shadow:** v0.1 still owns `Documents\Weight\weight-log.csv`.
  - The `weight.import` job reads it every 5 minutes from `ctx.legacyDocuments` (v0.1's Documents folder), as do `weight.history` and `weight.dashboard` before they answer. It mirrors the file into `weight_entries`, deletions included.
  - After each import it checks **parity**: the export rendered from the table, compared with v0.1's bytes. The widget's footer shows "matches v0.1", or the days that differ. The core log records counts and the state only.
  - `weight.log` is refused (it `mutates`), and so is the export.
- **Write,** after `cli plugins mode weight write` and a shell restart:
  - `weight.log` saves weigh-ins into the database, which is the only copy (ADR-0013);
  - only if the owner set export folders is the log also written there in v0.1's format (`<folder>\Weight\weight-log.csv`), after each log and nightly at 03:45 (`weight.export`);
  - core stops bridging `legacy.weight_history` and `legacy.weight_log`, and the assistant answers the weight area from here.
  - **A rollback:** `cli plugins export weight <Documents>` writes v0.1's file from the database, then `cli plugins mode weight shadow`, a shell restart, and starting v0.1's widget again.

## Actions, event and jobs

| Name                                | What                                                                                                                                                                                                                                                                                                     |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `weight.history { from?, to? }`     | v0.1's `weight_history`: the range (default the 31 days up to today), the count, the whole log's size, first and latest weigh-ins, start, end, change, min, max, average and the last weigh-in before the range. It lists entries up to 90, and Monday-based weekly averages beyond that. A Claude tool. |
| `weight.log { weight, date? }`      | v0.1's `weight_log`: today by default, 50–700 lbs (the same in kg), no future days. It replaces an existing day and returns the old value. Changes data, so it works in write mode only. A Claude tool.                                                                                                  |
| `weight.dashboard {}`               | Everything the widget draws, plus the mode and the parity. Not a tool.                                                                                                                                                                                                                                   |
| `weight.updated`                    | Sent after a log or an import that changed something. It carries a time and a count, never a weight.                                                                                                                                                                                                     |
| `weight.import` (every 5 min)       | Shadow only: the re-import and the parity check.                                                                                                                                                                                                                                                         |
| `weight.export` (03:45, catches up) | Write only: the export to the owner's export folders, if any, or to the folder `cli plugins export` names.                                                                                                                                                                                               |

## Data

`weight_entries` holds one row per day:

- `day` (the owner's day);
- `lbs`, as v0.1's file has them;
- `logged_at` in UTC;
- `logged_at_text`, exactly as v0.1 wrote it. v0.1's widget and hub write different formats, and the export reproduces both.

## Differences from v0.1

- **Units:** weights are shown and taken in the profile's unit. They're stored in lbs, so the file doesn't change. A kg owner sees one decimal of kg.
- **`weight.history`'s keys:** `weight`, `change`, `min`, `max`, `avg`, `weekOf` and `unit`, where v0.1 had `lbs`, `change_lbs` and so on.
- **Backup mirror:** v0.1's `data\weight-backup` copy is gone. Core's nightly database backups replace it.
- **Today's time:** the status line shows the time today's weigh-in was logged in the window's own locale, where v0.1 used the machine's.
- **Tooltips:** the charts' tooltips are SVG titles. The daily chart's dots have them too, where v0.1 only had tooltips on the weekly bars and the heatmap.
