# red-light

Red Light keeps the score of the lock nudges (#145, #491): a goal missed by its time holds a room's lights red until it is done, and this portal counts how that went. It is counted, never judged: no AI runs in the score; one capped call drafts a rule the owner typed (ADR-0037).

**What it may change outside itself** (ADR-0037): only what the owner does in its window. A rule is for one bulb (ADR-0037 decision 3): the rule typed in the box of a picked bulb is drafted, shown as one plain line, and set by the owner's Set rule click, which calls core's `nudges.setLight` (core checks every value again); Change time on a goal calls core's `nudges.setTime`, Delete on a bulb's rule `nudges.clearLight`, and Delete on an old room rule `nudges.switchOff`, on the owner's click only. Red Light no longer files proposals. Its manifest `uses` those four, `nudges.allowLock` (the Allow button beside the line that says the lights portal's lock still asks first, Ask to Auto and nothing else), `nudges.setBack` (a ruled bulb's Back after: its one entry of minutes), `hue.rooms` (a read, for an old room rule's name) and `hue.lights` (a read, for the bulbs and a rule's bulb). It never locks, unlocks or starts a nudge, and it writes only its own table, from the events it listens to. The owner can set any of them to Never in Red Light's master in the hub (core ships them at auto). Its own `red-light.draftRule` ships at Never, so another portal that names it in `uses` is refused; its own widget calls it with its own scope, which `may` never stops.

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

While a light is red: the timer, and each goal that turned it red by its portal's glyph and name and the nudge's own title (`goal` in core's reduced `GET /v1/nudges` view). A light is red only while the lights portal reports one held (`hue.lights`' `locked`; the lock events and open runs stand in when it can't be read): a goal whose time passed with no light held shows as a quieter "A goal is overdue" card with the same goal lines. Then the score's panels, the week's bulbs, the next deadline's time (never its name), then every bulb the lights portal lists (`hue.lights`), each in one place (`docs/design/v1-screens.md` section 8). **Rules**, grouped by goal: a head line with the goal, how many bulbs, its time once (today or tomorrow) and Change time (which says how many bulbs move with it), and under it each bulb with a mark and a word for its state (armed, red now with how long, switched off, unreachable, or won't turn red while core's lock can't run: the view's `lock` says whether it can and why not, and one line above the rules says so, with an Allow button that calls `nudges.allowLock` from the click when the lights portal's lock still asks first; none when it is set to Never or the lights portal is off) and Delete (which asks once more in the row; for a red bulb it says the goal's other bulbs go back for today too). Under each ruled bulb, its come-back time in words ("back after 5 min", "back at once", "stays off": the view's `backAfter`) and a quiet Back after that opens the choices (At once, 5, 15, 30 min, Never) in place; a click calls `nudges.setBack` and closes them, and while the bulb is red the open row says it applies from the next time it turns red. In the gate's disc that line shows on hover and focus only. An old room rule is one quiet row with its Delete. **Free bulbs**: the colour bulbs with no rule, by room; picking one opens the box for that bulb (a line and Draft; a line that names no goal or time is answered with the goals a rule can use). After Draft the box shows what it understood as one line, a gold Set rule, and Change (back to the typed line); when the goal already drives other bulbs at another time it says how many move with it, and while the lights portal's lock still asks first it says Set rule also lets that portal lock a light without asking (core moves the lock from Ask to Auto with the rule, and refuses the rule when it is set to Never). Set rule calls `nudges.setLight` from the click only, then the box closes and the bulb shows under its goal; a refusal shows core's plain line in the box. The body reads core's list every 30 seconds, so a rule set elsewhere shows soon. Whites-only and brightness-only bulbs sit behind one line "<n> bulbs can't show red". On the portal's page the score is one strip and Rules and Free bulbs sit side by side. A rule's bulb or goal isn't changed from the list: delete it and make a new one. Names are rendered as text. With an older core the nudges carry no `lights`, so every colour bulb shows as free; without `hue.lights` one line says the lights app can't list its bulbs yet.

## Actions

- `red-light.score { week? }` (a read): the numbers above for the week of `week` (this week when left out), the clean weeks, the all-time numbers and the record week, and whether a light is red now (with the open runs' nudge names), or the open runs' nudge names as `overdue` while no light is held.
- `red-light.draftRule { text, goals, light }` (a write, not a tool, not automatable): the typed line (at most 200 characters), the goals the widget read from core's nudge list, and the bulb the owner picked (a bridge light id). A rule is for one bulb (ADR-0037 decision 3). It reads `hue.lights` and refuses, with no AI call, a bulb that is not there ("That bulb is no longer in the lights app.") or can't show colour ("That bulb can't show red."). Then it makes one `ctx.ai` JSON call (a fixed small model at low effort, at most 1,000 tokens with its thinking counted in them, `aboutOwner: false`, the line sent as data, no light's or room's name in it) that can only pick a goal and an `HH:MM` time from the list. It answers `{ rule: { nudge, time } | null, line }`: the line built by code from the goal, the time and the bulb's name ("Example Goal by 10:00, or Example Lamp turns red"), or `rule` null with a plain line for an answer off the lists. It changes nothing and proposes nothing; core's `nudges.setLight` checks every value again and refuses a bulb that already has a rule. One draft at a time; a cap, a missing key or a chain with no AI answers 409 with one plain line. The typed line is never stored or logged.

`red-light.hint` went with the puzzle (#588): the red card names the goal at once. A home that saved a `may` level for it still starts; core ignores a level for an action a portal no longer ships.

## Events, views and the daily line

- `red-light.updated` (retained), sent when a run is recorded or a light turns red or back: `{ at }`, for the widget. No named events: nothing happens in it that another portal would wait for.
- Glance `next` (shape `due`, #701): while a light is red, what is red ("Example Lamp is red", "2 lights are red", or "A light is red" when the lights portal can't say), since when, and "Red"; no item otherwise. A rule's next deadline isn't offered: core gives a portal's server no read of its nudges' times.
- Glance `line` and the compact line: "Red light · 12 min" (tone `warn`) while a light is red, "Overdue" (tone `neutral`) while a goal is overdue with no light held, else "3 dodged · 14 red min".
- Daily line: "Red lights: 2 dodged, 1 fixed, 14 minutes red.", and nothing for a day with no runs.

## Data

`red_light_runs`, one row per nudge and day: `day`, `nudge`, `portal`, `started_at`, `ended_at`, `outcome` (`dodged`, `fixed`, `gave_up`, or null while open), `seconds`, `hinted` (unused since #588, kept), `created_at`, `updated_at`. Ids, days, times and numbers only (sensitivity: `general`).
