# Weight

Daily scale weigh-ins, ported from v0.1's weight widget. No AI.

## The widget

The body is shown in the console's pane, kept open beside the console, or on the hub screen as the portal's page (`docs/design/desktop-console.md`, sections 8 and 9). It passes `family="glass"` and takes the `console` family on where the page that shows it says so; its glance views are the free `line` (its state words and daily line, in the rail), `trend` and the card `goal`. Its parts, as section 2 of `docs/design/v1-screens.md` first drew them:

- **Header:** the title and the subtitle ("Weighed today at 7:12 AM", or "Last weighed Tue" in no tone: a missed day is no warning, #1434).
- **One-line words** (`compact`, #295; nothing draws them since ADR-0039, when the rail's `line` glance took that place): today's weight and the 7-day change, or the last weight and "last weighed Tue".
- **Up to six stats in three rows of two** (two rows of three in the grown console): Current (with the day it is from, "last weighed …" before today's), 7-day average (the mean of the weigh-ins in the 7 days ending today, with how many), Goal, Change 7d, Change 30d and Since start. Goal shows the goal weight and how far the 7-day average is from it ("4.6 lbs to go", or "Reached"); Set, or Change, in its title row opens a field in the tile with Save, Clear and Cancel. A change is signed, in the good tone when it moves toward the goal (down to a goal set from above, up to one set from below) and plain otherwise: never a warning for a direction (#1434). Change 7d compares with the last weigh-in 7 days back, but only one at most 10 days before the latest; Change 30d likewise within 37 days, so a gap never reads as "in 7 days". A stat with no value yet is left out; the Goal tile always stays, as it holds Set.
- **The sparkline:** the last 30 days of weigh-ins, with the high and low at its left and the first and last days under it, taking the pane's free height (#1434). With fewer than two weigh-ins it is a flat empty line.
- **The weigh-in box:** the field, the unit and the Log button. It asks before replacing today's weigh-in.
- **In the desktop scene** (#388): the `scale` glyph and the glance view `trend`, a graph of the sparkline's points with the latest weight and the 30-day change (before today's weigh-in, how old the weight is: "last weighed Tue"), built by `weightTrend` in `glance.ts`, which the sparkline draws from too.
- **The Weigh-in and goal tile** (the card `goal`, ADR-0032; the owner picks it, it fills no slot by default): four plain numbers: today's weight ("--" until today has a weigh-in), the 7-day average, the goal weight and how far the average is from it. A press opens the body under the tile.
- **More** (closed by default): the daily chart with its 7-day average over 30d, 90d, 1y or All; the weekly averages over 12 weeks; and the 12-week logging heatmap with the streak.

## Goal weight

`weight.setGoal` keeps one goal weight in `weight_goal`, in the owner's unit; null clears it. The owner sets it in the Goal tile or by asking Silas, who holds it for a Save like any write. What is measured against it is the 7-day average, or the latest weigh-in when the last 7 days have none. The goal remembers where that measure stood when it was set, which says whether the way to it is down or up: it is reached once the measure is at the goal or past it on that side. A goal set before any weigh-in has no side and is reached only at the goal itself.

## Weigh-in time and nudge

- **Want `weighInBy`:** "Weigh in by", a time of day; no goal by default. `met` is true for a day once that day has a weigh-in in `weight_entries`, for the day asked about, never today's state.
- **Nudge `weight.weighIn`** (ADR-0033): at that time, if the day has no weigh-in, a room's lights lock in one colour; 45 minutes later a message names the weigh-in. It ends when `weight.logged` arrives and `met` is true for the nudge's day, on Not today, when the owner switches it off, or when its day ends (`window: 'untilDayEnd'`). It ships off, and so does its lock.
- **Switching it on:** set "Weigh in by" under Portal masters on the hub's Silas page, then in the Nudges card switch the nudge on, its lock on, and choose the room. The lock runs only once the lights portal's lock action is Auto under Portal masters.

## Telegram

Answered by core without the assistant, so it costs no AI (ADR-0014, #680):

- **`/weight 80.0`** saves today's weigh-in in the owner's unit, with the same checks, row, export and events as `weight.log`. A decimal comma works too, and so does a unit after the number, with or without a space (`/weight 220lb`, `/weight 80 kg`); a weight in the other unit is converted to the owner's, and the reply shows what was typed beside it. The reply gives the saved value and unit and the value it replaced if there was one, then leads the trend with the 7-day average against the week before and the days in a row ("Saved 80.0 kg. 7-day average 80.4, down 0.3 from the week before. 5 days in a row.", #1434). Out of range, it answers with `weight.log`'s range line; anything that is not a number gets the usage line; neither saves.
- **`/weight`** alone says where today stands: today's weigh-in with the same trend, or "No weigh-in yet today" with how old the last one is ("Last weighed Tue: 80.4 kg.").
- **`weight 80.0` or `weight 220lb` sent alone** (any case, spaces around) is claimed as `/weight`. A sentence, a word after the number that is not a unit, two numbers or the keyword alone are left to Silas, and so is a bare number: it may answer Silas's own question.
- Today only: another day goes through the widget or Silas. The weigh-in nudge's message names the command.

## Data and exports

`weight.log` saves weigh-ins into the database, which is the only copy (ADR-0013). Only if the owner set export folders is the log also written there in v0.1's format (`<folder>\Weight\weight-log.csv`), after each log and nightly at 03:45 (`weight.export`).

## Actions, events and jobs

| Name                                     | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `weight.history { from?, to? }`          | v0.1's `weight_history`: the range (default the 31 days up to today), the count, the whole log's size, first and latest weigh-ins, start, end, change, min, max, average, the last 7 days' average (`avg7`), the goal when one is set and the last weigh-in before the range. It lists entries up to 90, and Monday-based weekly averages beyond that. A Claude tool.                                                                                                |
| `weight.log { weight, date?, replace? }` | v0.1's `weight_log`: today by default, 50–700 lbs (the same in kg), no future days. It replaces today's weigh-in and returns the old value. A past day that has one keeps it unless `replace` is true: without it, nothing is saved and it refuses with `day_has_weigh_in`, naming the weigh-in that day has, so Silas can ask (#1398). Also returns the days in a row with a weigh-in, the 7-day average and its change, so Silas never counts them. A Claude tool. |
| `weight.setGoal { weight }`              | Sets the goal weight (50–700 lbs, the same in kg), or clears it with null. It returns the goal now and the one it replaced. A Claude tool; not automatable.                                                                                                                                                                                                                                                                                                          |
| `weight.dashboard {}`                    | Everything the widget and the tile draw, with `avg7` and `goal`. Not a tool.                                                                                                                                                                                                                                                                                                                                                                                         |
| `weight.today {}`                        | A check (#1419): `{ logged }`, whether a weigh-in is saved for the owner's today, never the weight. A rule asks it about now ("only if I haven't weighed in"). Not a tool.                                                                                                                                                                                                                                                                                           |
| `weight.updated`                         | Sent after a log or a change to the goal. It carries a time and a count, never a weight.                                                                                                                                                                                                                                                                                                                                                                             |
| `weight.logged`                          | Named event (ADR-0026), not retained: a weigh-in was saved. `{ day, replaced, at }`: the day it's for, whether it replaced that day's earlier one, and when. Never a weight.                                                                                                                                                                                                                                                                                         |
| `weight.export` (03:45, catches up)      | The export to the owner's export folders, if any.                                                                                                                                                                                                                                                                                                                                                                                                                    |

## Data

`weight_entries` holds one row per day:

- `day` (the owner's day);
- `lbs`, as v0.1's file has them;
- `logged_at` in UTC;
- `logged_at_text`, the local time as written; rows that came from v0.1 keep its formats, and the export reproduces them.

`weight_goal` holds at most one row (`id` 1): `lbs`, `from_lbs` (the 7-day average when it was set, the latest weigh-in when the last 7 days had none, or null) and `set_at` in UTC.

## Differences from v0.1

- **Units:** weights are shown and taken in the profile's unit. They're stored in lbs, so the file doesn't change. A kg owner sees one decimal of kg.
- **`weight.history`'s keys:** `weight`, `change`, `min`, `max`, `avg`, `weekOf` and `unit`, where v0.1 had `lbs`, `change_lbs` and so on.
- **Backup mirror:** v0.1's `data\weight-backup` copy is gone. Core's nightly database backups replace it.
- **Today's time:** the status line shows the time today's weigh-in was logged in the window's own locale, where v0.1 used the machine's.
- **Tooltips:** the charts' tooltips are SVG titles. The daily chart's dots have them too, where v0.1 only had tooltips on the weekly bars and the heatmap.
