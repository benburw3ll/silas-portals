# red-light

Red Light keeps the score of the lock nudges (#145, #491): a goal missed by its time holds a room's lights red until it is done, and this portal counts how that went. It is counted, never judged: no AI runs in it.

**It changes nothing outside itself.** Its manifest `uses` no action (no lock, unlock or nudge action), and it writes only its own table, from the events it listens to.

## What it counts

It listens to core's `core.nudgeStarted`, `core.nudgeEnded` and `core.nudgeDodged`, and to the lights portal's `hue.lockChanged`. Only nudge events with `lock: true` count; the others change nothing. One run per nudge and its day:

- `core.nudgeDodged`: a **dodged** run (the goal was met before its time, so no light went red).
- `core.nudgeStarted`: an open run. A repeated start changes nothing.
- `core.nudgeEnded`: closes it, `acted` as **fixed**, `dismissed` and `expired` as **gave up**, with the event's seconds as its red time. An end with no open run (the portal was off when it started) adds a closed one; a repeated end changes nothing. A run left open for more than a day no longer counts as open.
- `hue.lockChanged`: whether a room is locked red and since when, kept in memory for the timer. Until the first one after core starts, the open runs stand in for it.

## The score

- **Headline:** dodged this week, and red minutes this week against the seven days before its Monday (lower is better).
- **Fixed** and **gave up** this week, and the **fastest fix** (the smallest red seconds of a fixed run).
- **Red minutes:** the red seconds of fixed and given-up runs, in whole minutes rounded up, so a light that went red never counts as 0.
- **The week's string of lights:** Monday to Sunday of the owner's week. Warm: a day with at least one dodge and no red time. Red: a day with red time, or a run still open. Grey: nothing due, or not yet. It starts fresh every week.
- **Clean weeks:** finished weeks with every bulb warm or grey and at least three warm. The current week never counts until it ends.
- **All time:** lights turned off (fixed), lights dodged, and the **fastest fix ever**.
- **Red over 4 hours:** how many lights stayed red over 4 hours before they were fixed or given up, all time. A plain count, never a warning; a light still red counts once it ends.
- **The record week:** the week with the most dodged lights, the earliest on a tie, shown with this week's dodges beside it. One constant, `RECORD_MEASURE` in `server/score.ts`, picks the measure (`dodged` or `fixed`). A later week can pass the record; nothing takes it away.

There are no rewards that can be lost and no long streak to break.

## The widget

While a light is red: the timer, and each goal that turned it red by its portal's glyph and name and the nudge's own title (`goal` in core's reduced `GET /v1/nudges` view). Then the score's panels, the week's bulbs, the next deadline's time (never its name), and a **Rules** section, empty for now: rules are made in the hub.

## Actions

- `red-light.score { week? }` (a read): the numbers above for the week of `week` (this week when left out), the clean weeks, the all-time numbers and the record week, and whether a light is red now (with the open runs' nudge names).

`red-light.hint` went with the puzzle (#588): the red card names the goal at once. A home that saved a `may` level for it still starts; core ignores a level for an action a portal no longer ships.

## Events, views and the daily line

- `red-light.updated` (retained), sent when a run is recorded or a light turns red or back: `{ at }`, for the widget. No named events: nothing happens in it that another portal would wait for.
- Glance `line` and the compact line: "Red light · 12 min" (tone `warn`) while a light is red, else "3 dodged · 14 red min".
- Daily line: "Red lights: 2 dodged, 1 fixed, 14 minutes red.", and nothing for a day with no runs.

## Data

`red_light_runs`, one row per nudge and day: `day`, `nudge`, `portal`, `started_at`, `ended_at`, `outcome` (`dodged`, `fixed`, `gave_up`, or null while open), `seconds`, `hinted` (unused since #588, kept), `created_at`, `updated_at`. Ids, days, times and numbers only (sensitivity: `general`).
