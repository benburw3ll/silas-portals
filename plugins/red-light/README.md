# red-light

Red Light keeps the score of the lock nudges (#145, #491): a goal missed by its time holds a room's lights red until it is done, and this portal counts how that went. It is counted, never judged: no AI runs in it.

**It changes nothing outside itself.** Its manifest `uses` no action (no lock, unlock or nudge action), and its only write, the hint, touches its own table.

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
- **The week's string of lights:** Monday to Sunday of the owner's week. Warm: a day with at least one dodge and no red time. Red: a day with red time, or a run still open. Grey: nothing due, or not yet. A day with a fix made without a hint carries a spark. It starts fresh every week.
- **Clean weeks:** finished weeks with every bulb warm or grey and at least three warm. The current week never counts until it ends.

There are no rewards that can be lost and no long streak to break. Portals appear only by glyph and title, never with words about what their goal is.

## Actions

- `red-light.score { week? }` (a read): the numbers above for the week of `week` (this week when left out), the clean weeks, and whether a light is red now.
- `red-light.hint` (`mutates`, ships `may: ask`): reveals which portal's open lock run turned the light red, and marks it hinted, so its fix earns no spark.

## Events, views and the daily line

- `red-light.updated` (retained), sent when a run is recorded or a light turns red or back: `{ at }`, for the widget. No named events: nothing happens in it that another portal would wait for.
- Glance `line` and the compact line: "Red light · 12 min" (tone `warn`) while a light is red, else "3 dodged · 14 red min".
- Daily line: "Red lights: 2 dodged, 1 fixed, 14 minutes red.", and nothing for a day with no runs.

## Data

`red_light_runs`, one row per nudge and day: `day`, `nudge`, `portal`, `started_at`, `ended_at`, `outcome` (`dodged`, `fixed`, `gave_up`, or null while open), `seconds`, `hinted`, `created_at`, `updated_at`. Ids, days, times and numbers only (sensitivity: `general`).
