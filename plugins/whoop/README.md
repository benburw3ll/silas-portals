# WHOOP

Recovery, strain and sleep from WHOOP's developer API v2, ported from v0.1's WHOOP widget.

## The widget

The body is shown in the console's pane or kept open beside the console (`docs/design/desktop-console.md`, sections 8 and 9), whole in the pane: its manifest's `sizes.wide` is the pane's own 656 by 632, so the console grows nothing and its header has no Expand (ADR-0069). It passes `family="glass"` and takes the `console` family on where the page that shows it says so; its glance views are the free `line` (its state words and daily line, in the rail and a Glance tile) and `rings` (ADR-0048, "Sleep, recovery and strain"): three rings for a Glance tile, from the stored snapshot only (`scores.ts`). Sleep performance is toned in WHOOP's bands (good from 85, warn from 70), recovery in v0.1's zones, day strain out of 21; while a fetch fails the tile keeps the last good scores. Beside the tile's name is the 7-day average bedtime, with how it moved from the week before ("Avg bedtime 11:42 PM, 25m earlier"), the view's `note`. The daily line says the same scores ("Sleep 88%, recovery 64%, strain 9.1."), or "WHOOP last synced yesterday." ("on Mon, Dec 1" further back, never a day key, #1442) on a later day. Only a fetch that worked counts as a sync: while WHOOP isn't connected there is no line, and a failing fetch gives its last good scores or says it couldn't sync (or needs signing in again) and when it last did (#1143). Its parts, as `docs/design/v1-screens.md` section 2 first drew them:

- **the status line:** "Synced at 7:05 AM" in the owner's time zone (with the weekday when it wasn't today), or "Connect WHOOP to see your data", "Login expired: reconnect" and "Offline: last data …" in their tones;
- **three dials in a row** of three equal columns, each dial centred in its own, at any width down to the compact 380 (#1302):
  - recovery, coloured green from 67 and yellow from 34, with the HRV under it ("HRV 64 ms");
  - day strain, "of 21";
  - sleep performance, with the hours slept ("7h 42m");
- **Average bedtime:** one line under the dials, "Average bedtime 11:42 PM, last 7 nights": the time the owner falls asleep, averaged (below). It says how many nights it has when WHOOP is missing some, and isn't there with none. Once both weeks have 3 nights it ends with the change, "25m earlier than the week before": in the good tone when earlier, in plain text when later, and "about the same" under 5 minutes;
- **Recovery, last 7 days:** a bar a day in its zone's tone, the value above it and the weekday's first letter below; a day with no cycle is an empty slot. The bars are drawn at their measured width, so a lone chart shares the dials' left and right edges, and so do the two charts side by side. Strain is in its dial, so there is no strain line;
- **Bedtime, last 12 weeks** (`ui/BedtimeTrend.tsx`): each night as a faint dot and the 7-night average as a line, on a clock axis with the earlier times at the top, so going to bed earlier climbs. It covers the weeks there are nights for, from 4 to 12, and each day says its night and its average on hover. Beside the recovery bars where the body is `ROOMY`, under them in a narrower one, and not there until two days have an average;
- **More,** open wherever the body is at least 480 px wide inside (`ROOMY`: the pane, a kept body at full size), with no press: the bars stand taller and More is a grid of stat tiles, resting heart rate, HRV, SpO2, skin temperature, sleep performance and efficiency, and the day's average and maximum heart rate, then Refresh now. A narrower body (the widget's own 340, a kept body on a small screen) folds it into one line: resting heart rate, SpO2 and skin temperature, and Refresh now;
- **the one-line words** (`compact`, #295; nothing draws them since ADR-0039, when the rail's `line` glance took that place): the recovery ("78%") in its tone, then strain and sleep, named ("Strain 12.4 · Sleep 7h 42m", #1442); "--" with "Set up in the hub" while WHOOP isn't connected.

Without a sign-in, Connect WHOOP takes the body's place. There's no stress dial: WHOOP's API v2 has no stress data (#39), and the snapshot's `stress` entry says so for the assistant. No AI.

## Fetching and signing in

- **Fetching:** `whoop.fetch` runs every 15 minutes, as v0.1's fetch did. It refreshes the token through `ctx.secrets.rotate` when less than 5 minutes are left, or once after a 401, and builds the snapshot from the API.
- **The average bedtime** (`bedtime: { average: "23:42", nights: 7 }`, `bedtimeOf` in `server/snapshot.ts`) comes from the 9 days of cycles the history already reads, so it costs no request. WHOOP starts a cycle at sleep onset, so a cycle's local start, in its own `timezone_offset`, is the bedtime; a nap isn't a cycle. The nights are the 7 ending on the newest one, told apart by the day woken into, so 00:30 and 23:30 on one date are two nights. They are averaged as minutes past noon, so 23:30 and 00:30 average to midnight. `whoop.data` carries it, so Silas can say it.
- **The bedtimes kept** (`server/nights.ts`): every fetch keeps the nights of those 9 days in `whoop_days` (`bedtime_ms`), for good, so progress shows over weeks and months. WHOOP's newest word for a night wins, since it moves a night's start while it scores it. The sums and words the server, the tile and the body share are in `bedtimes.ts`.
- **The year before:** `whoop.pastNights` reads the past 365 days of cycles once (about 15 requests), after a fetch that worked, and fills only the days with no bedtime; `whoop_snapshot.past_nights_at` says it is done. A failure is tried again at its next run.
- **Reads:** a read finds the snapshot stale after 15 minutes and fetches first.
- **Signing in:** `whoop.connect` signs in through core's callback on `http://localhost:8767/callback` (`ctx.loopback`). **That URI must be registered in the WHOOP developer dashboard.**

## Actions, events and jobs

| Name                                       | What                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `whoop.data {}`                            | v0.1's `whoop_data`: `{ ok: true, ...snapshot }`, the snapshot in `latest.json`'s shape and field names (`recovery`, `strain`, `history`, `stress`, `sleep`, or an error with `last_good`). A Claude tool.                                                                                              |
| `whoop.dashboard {}`                       | The snapshot, its source (`core`, or `v0.1` before the first fetch after the cutover), whether WHOOP is connected, and the nights the body's trend draws. Not a tool.                                                                                                                                   |
| `whoop.refresh {}`                         | Fetches now. Not a tool.                                                                                                                                                                                                                                                                                |
| `whoop.days { from, to }`                  | The days kept from `from` to `to`, one row a day: `recovery`, `strain`, `sleepHours`, `sleepPct`, each null when WHOOP has none. Read from `whoop_days`, never fetched; for Meal's calendar (`uses`). Not a tool.                                                                                       |
| `whoop.bedtimes { weeks }`                 | The bedtime over time, from `whoop_days`: the average of each of the last `weeks` weeks (7 nights each, ending on the newest), `minutesEarlier` (the newest week against the one before), the nights of the last 14 days and the first night kept. A Claude tool, for progress on going to bed earlier. |
| `whoop.connect {}`                         | Opens WHOOP's sign-in page with v0.1's scopes, waits up to 10 minutes for the callback on port 8767, stores the tokens and fetches. Not a tool.                                                                                                                                                         |
| `whoop.updated`                            | Sent when the snapshot is stored. It carries a time and a status, never a value.                                                                                                                                                                                                                        |
| `whoop.recoveryScored`                     | Named event (ADR-0026), not retained: a fetch found a newly scored recovery, usually soon after waking. `{ cycleId, at }`: WHOOP's cycle id and when WHOOP made the recovery. Never the score: `whoop.data` has it.                                                                                     |
| `whoop.fetch` (every 15 min)               | The token, then WHOOP.                                                                                                                                                                                                                                                                                  |
| `whoop.pastNights` (5, 20, 35 and 50 past) | Once, after a fetch that worked: the past year's bedtimes. Nothing after that.                                                                                                                                                                                                                          |

## Data and secrets

- `whoop_snapshot`, one row: the latest snapshot as JSON, its source and when it was stored. It lives in the database only (ADR-0013); WHOOP's data can always be fetched again, so there's no export.
- `whoop_days`, one row a day (`server/days.ts`): each snapshot stored (a fetch, a refresh, a sign-in, or a failing fetch's last good data) upserts its history days' recovery and strain, its nights' bedtimes (`bedtime_ms`: ms past noon the day before, on that night's own clock, so 12 h is midnight; a day may hold only that, and `whoop.days` leaves it out), and its one main sleep on the day of the latest recovery's cycle (WHOOP opens a cycle at sleep and scores its recovery from that night), only when the sleep's `cycle_id` is that cycle: a fetch that reads last night's sleep before WHOOP made its recovery keeps the sleep off the day before. A day is the one the owner woke into: its cycle's local start plus 12 hours, the history day's `day` (#1296), so a night begun at 22:40 and one begun at 00:30 both land on the morning after; never the date the cycle started, which the 7-day chart keeps. A history day with no `day` (a snapshot stored before the rule) writes no row. A kept number is never overwritten with null; nothing is pruned.
- The secrets, as `ctx.secrets` names them:
  - `client`: `{ client_id, client_secret }`, stored with `cli secrets set whoop.client` (the value on stdin);
  - `tokens`: v0.1's `whoop-tokens.json` fields, stored by `whoop.connect` and its refreshes.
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
- v0.1's own `whoop-lib.ps1` turned them into the `*.expected.json` snapshots and `*.requests.json` request lists, with its HTTP call stubbed, before v0.1 was retired. They're frozen now.
- `server.test.ts` expects the same from the plugin.

## Differences from v0.1

- **`{}` becomes null.** Where v0.1 has no value to round (a cycle still being scored, a missing recovery), PowerShell's `$(if …)` yields nothing, and `ConvertTo-Json` writes `{}`. The plugin writes `null`.
- **`updated_at`** is UTC ISO; v0.1 wrote local time with an offset.
- **Error text:** an error snapshot's `error` is the plugin's own short message ("WHOOP answered 503 for /v2/recovery"), never a response body.
- **The callback port** is 8767, always; v0.1 took it from its config's redirect URI.
- **Refreshes:** a fetch refreshes the token at most once, where v0.1 could refresh again on a second 401 in the same fetch.
- **Dropped:** the login dialog's paste-the-URL fallback, and the "Open folder" menu item.
- **The middle zone** is the glass family's warn colour; v0.1 drew it yellow.
- **A history day's `day`:** the day woken into from the cycle's night, which v0.1 didn't have; `whoop_days` keys by it. The golden tests compare the history without it.
- **The sleep's `cycle_id`:** the cycle the main sleep opens, which v0.1 didn't keep; `whoop_days` checks it. The golden tests compare the sleep without it.
- **The average bedtime:** v0.1 had none. The golden tests compare the snapshot without it.
- **The layout:** v0.1's line of four numbers went: HRV is the recovery dial's sub, and the other three are under More. Hours slept read "7h 42m", where v0.1 wrote "7:07 h".
