# Hue

Philips Hue lights through the bridge on the home network: rooms and zones with a switch and a brightness bar, each room's lights, scenes with their colours, a colour picker, AI mood lighting, light themes and animations, and how long each room has been on. It also asks over Telegram whether to turn off a room that has been on too long. It ports v0.1's Hue widget and the hub's Hue code (`hueTick`, `hueCallback`, `/hue`).

## The widget

The **Lights** widget (#356) is one row per room or zone, in the bridge's order, under the status line "Hue · 3 of 4 rooms on" (or "All off"):

- **A row:** a round dot in its lights' own colours (grey when off), the name, its state in muted type ("Warm white · 47% · on 1h 5m", "2 of 3 lights · Blue · 80%", or "Off"), a thin brightness bar and a switch. The bar is the control: a click or drag (or the arrow keys) sets the room's brightness through `hue.apply` when it lets go.
- **A click on the name** opens, under the row, its lights with their switches and colour dots, its scenes and the room's colour picker; a second click folds it, and only one room is open at a time. An unreachable light says "Not reachable" in warning type.
- **At the bottom:** the all-lights switch, the stale badge, and the AI mood box folded behind "Describe a mood".
- **Folded** (#295), the line is the rooms on as "N of M" and the brightest room with its level, or "All off".

## The Lights card in a glance slot

The glance view `rooms` ("Room switches", shape `card`, ADR-0032, #473) is a card the owner can pick for a glance slot in the hub; the portal's own "At a glance" line (`line`, `server/glance.ts`, #1272) stays the default. That line says how many lights in rooms are on ("2 of 5 lights on", "All 5 lights off") from the poll's last read, the day's line before the first read, and "No data yet" only with no bridge or no lights. In a slot window of its own, under this portal's token, `cards.rooms` (`ui/index.tsx`) shows every room (zones are left out, as in the body) as a pill that is its switch, in the bridge's order: while on, the pill is tinted in its lights' own colour with a glowing dot; while off, it is a hollow dot in muted type. A click calls `hue.apply` the way a row's switch does; the pill shows its new state at once and the next dashboard puts it right, and a refused switch goes back and says why on one line for a few seconds. The pills wrap into two rows at most, measured once per set of rooms; with rooms left over, the last place is "+N", which opens the widget's body under the slot. Beside them a power button turns every light off and back through `hue.switchAll`: off saves each light that is on (and reachable) as it is, in `hue_all_off`, then turns every light off; on puts those lights back as they were, paced under the bridge's limit, and the save goes (with none saved, every light comes on; switched off with nothing on, an earlier save is kept). Its tooltip says what it will do ("Bring 5 lights back as they were"). When the bridge is not set up, the slot's frame says "Needs setup"; when it isn't answering, the card says "Not responding".

## Where the data comes from

- **The bridge:** its v1 API over plain HTTP, as v0.1's hub calls it. Its address and key are core's secret `hue.bridge`, JSON with `bridge` and `username`, stored with `cli secrets set hue.bridge` (the value on stdin); the plugin reads it with `ctx.secrets.get('bridge')`. The key is part of every URL, so URLs and fetch errors never reach a message or a log.
- **On-for times:** `hue_onsince` (room id, name, since, and the group's type, `Room` or `Zone`). The poll keeps it: a room seen on gets a time, kept until the room is seen off. The daily line ("Lights on in Den and Studio.") names rooms only, up to three and then "and N more", as the widget does (#584); a row from before the type was kept counts once the next poll fills it.
- **Holds:** `hue_holds` (room id, end time, and the lights `hue.lightFor` turned on with their brightness, as the bridge showed them right after). Ids and numbers only. They survive a restart.
- **Locks:** `hue_locks` and `hue_lock_rooms` (below). Ids, times, numbers and the lights' own states only.
- **Themes:** `hue_themes` (#938): the owner's own themes, `own-<n>` with a name, up to six colours, a white in kelvin, a brightness and when it was last saved. The built-in ones are in `presets.ts`, not the table.
- **Animations:** `hue_effects` (#938): one row per room running one, with the animation, its theme, speed, start and end times, the lights' states from before it started and its lights in turn. Ids, times, numbers and the lights' own states only. They survive a restart.
- **All off:** `hue_all_off`: one row, the lights the card's all-lights switch turned off, by light id, each as it was (on, brightness, colour mode and colour), and when. Gone once the switch puts them back. Ids, a time and the lights' own states only.
- **Kept lights:** `hue_kept_lights` (#656, below): per light id, the saved state of a light a restore gave up on, its last reading, when it was kept and when it ends (a week on). Ids, times and the lights' own states only. They survive a restart.

## Holds (`hue.lightFor`, #160)

- **A light someone turned on is never turned off by a hold.** If any light in the room is on, `hue.lightFor` changes nothing and answers `{ changed: false }`.
- Otherwise it turns the room on (at `brightness` % when given) and stores a hold until now plus `minutes`. A second call while the room still shows what the hold set extends it, never shortens it.
- Each poll compares the room with what its hold set. A room someone changed since (a light switched on or off, the brightness moved) loses its hold at once and stays as they left it. A due hold whose room is unchanged is turned off; a refused turn-off keeps the hold, and the next poll tries again.
- If storing the hold fails, the room is put back off and the call fails, so nothing is left on with no hold to end it.

## Locks (#489)

A lock holds a room or zone in a colour until its caller ends it: the nudge engine (#145) locks a room red when a goal is missed by its time, and unlocks it when the goal is met. Every lock action ships `may: ask`, so nothing locks a room until the owner sets `hue.lock` to `auto`.

- **`hue.lock { room, key, fadeMinutes = 10, colour = "#ff0000" }`** reads the room's lights from the bridge and stores their states (`hue_lock_rooms`, one snapshot per room) with the lock's row (`hue_locks`, one per key) in one write, before any light changes. Then the lights turn one by one, spread evenly over `fadeMinutes` in the bridge's order (the first at once; 0 is all at once), with a 3-second transition. A light that was off comes on at 40%; a light that was on keeps its brightness. A light that shows only whites or brightness is dimmed to its lowest level if it was on, and left off if it was off. An unreachable light is tried again each poll. The room shows the colour of its oldest lock.
  - The same key again changes nothing. A second key on a locked room adds its row and changes nothing; the room is put back only when its last lock ends.
  - A group sharing a light with another locked group (a room and a zone) is refused: `{ locked: false }`.
- **`hue.lock { lights, key, … }`** (#642, ADR-0037 decision 8) locks single lights: 1 to 50 bridge light ids, each once, beside or instead of `room`. The lock is a set of its own: the listed lights the bridge has, in the order given, plus the room's lights when `room` is given too, with its own snapshot under its own id (`set-` and the first 16 hex characters of the key's SHA-256, never the key), kept and put back when that one lock ends. None of the listed lights on the bridge answers `{ locked: false, lights: 0 }`. A key already used for a room (or another set) is `key_busy`.
  - **One original per light.** Where another lock's snapshot (locked, held or being put back) already has a light, a new snapshot copies that saved state instead of reading the light, so red is never stored as a light's original. A room locked over a set's light copies the set's saved state the same way.
  - **One write a poll.** While two locks hold a light, it shows the colour of the lock that started first (ties by id). Each lock sets it when it is due under its own fade (a bulb's own lock doesn't wait for a room's fade), and a light already written in this poll isn't written again.
  - **No early release.** Putting back a room or a set leaves out a light another active lock still holds, so a bulb under a room's lock and its own stays red until both end, then goes back once, to what it was before either. A room is no longer refused because a set holds one of its lights; room against room still is.
  - The key is 1–120 of `A–Z a–z 0–9 . _ : -`, the room a room or zone the bridge knows, the colour `#rrggbb` (not black), `fadeMinutes` a whole number from 0 to 60.
- **Each poll** (after the holds, before the on-for times) sets back every due light that doesn't show the lock's colour (within 0.02 of its xy) or its dimmed level, including a room switched off, so `hue.set`, `hue.apply`, `hue.paint` and `hue.mood` still run but don't last. A light already showing it isn't written again, and one that doesn't take it after three accepted writes (a gamut the bridge doesn't report) is left as it is until its state changes. The fade is worked out from the rows, so a restart picks up where it was.
- **Back after (#672):** `hue.lock { …, backAfter }` takes, per bridge light id (at most 50), whole minutes from 0 to 120 or `null`, kept on the lock's row (`hue_locks.back_after`). Once the lock is held and a light it names has shown the lock's state, a poll that finds it reachable and changed (switched off, another colour, dimmed) notes the time, and the light is set back only when that is its minutes old: 0 is at once, `null` leaves it as the owner set it until the lock ends (the restore still puts it back to its original). The first turn, and anything during the fade, is never delayed; an unreachable light's wait starts when it is first seen reachable and changed. Where two locks hold a light, the shortest wait wins (a lock that doesn't name it gives 0). A waiting light gets no write, so it is never counted as a light that doesn't take the lock. The time a change was seen is kept in memory only: after a restart a held light's wait starts again. Lights not named, entries for lights the lock doesn't hold, and a lock with no `backAfter` behave as before. The wait is only a skip inside the poll's keep step, so nothing is written to a light after its lock has ended.
- **`hue.unlock { key }`** marks the lock `restoring` first (if that write fails, the lock holds and the caller tries again). When it was the room's last lock, every light that isn't back is sent its snapshot state, with a 2-second transition: on lights their brightness and their colour mode's own fields, off lights off (with those fields, so they come on later as they were). Each poll sends it again to a light that still shows the lock, or whose write failed, or that was unreachable; a light the owner changed after its restore is left alone. The poll gives up 10 minutes after the unlock, but only once it has tried three times, so a bridge or core that was down meanwhile still gets its tries. Then the rows go and `hue.lockChanged` says so. An unknown key answers `{ released: false }`, so a retry is always safe.
  - **A light the restore was still trying when it gave up** (a lamp off at the wall, a light that refused its write or didn't take it, #656) keeps its saved state in `hue_kept_lights`, written with the rows' delete, beside its last reading (what the lock left on it); only those lights do, reachable at that moment or not. A light that reads otherwise than when the restore first tried it was changed by hand, and is left as it is set with no row. When a poll sees a kept light reachable and still reading as it was kept, it is sent its saved state; the row stays until a later poll reads it back as that state, since a write the bridge accepts may still not reach the lamp. Reading anything else, it was changed since and is left as it is, and the row goes. A write that is refused or changes nothing is tried again on the next polls, at most three times per core process; then the light is left as it is and the row stays until it ends. A light in a lock's snapshot waits for that lock, a light missing from one reading waits too, and every row ends after a week, back or not. A row that doesn't read is dropped with a warning. A lamp that comes back on in its own default (warm white) reads as changed by hand and is left so. A new lock on the light takes the kept state as its original (the row goes with the lock's write). Logs carry counts only.
- **A lock lasts at most 20 hours.** The poll ends an older one as `hue.unlock` would, in case its caller never does.
- **`hue.cue { room, strength }`** makes a room breathe once (`short`, the bridge's `select`) or for 15 seconds (`long`, `lselect`), and sends no state: no light changes. A room under a lock isn't cued (`{ cued: false }`).
- **Next to a lock:** `hue.onTooLong` doesn't ask about a room under one; a `hue.lightFor` hold on it (or on a group sharing its lights) goes when the lock starts, and `hue.lightFor` answers `{ changed: false }`.
- **Ending every lock:** `hue.unlockAll` ends them all and puts every room back, for the hub's kill switch and `cli` (both come with the nudge engine, #145; the hub calls it as the owner). With core stopped or the portal switched off (the hub's Portals page), nothing holds the lights: they stay as they are and the Hue app changes them. The rows stay, so the lock picks up again when the portal is back, until its 20 hours are up.

## Themes (#938)

A theme is a set of colours (up to six), a white and a brightness. Twelve are built in (`presets.ts`: Neon night, Synthwave, Aurora, Deep sea, Sunset, Ember, Forest, Sakura, Focus, Reading, Relax and Nightlight); the owner's own come after them as `own-1`, `own-2` and on.

- **`hue.applyTheme { room, theme }`** paints a room or zone (room `"0"` is every light) in its lights' bridge order. The colour lights take the colours in turn (with three colours, the fourth colour light takes the first again), the lights that show only whites take the white (kelvin as mireds, within each light's range), and the lights that show only brightness take the brightness. Every light comes on at the theme's brightness, with a 0.4-second transition. A theme with no colours (Focus, Reading, Relax) gives every light the white. Unreachable lights are skipped. The writes go one after another, at most 10 a second. It answers the dashboard.
  - A room under a lock (see "Locks") isn't changed: it is refused with `locked`. A room with an animation running loses it first, and its lights aren't put back.
- **`hue.themes`** lists the built-in themes, then the owner's in the order they were made.
- **`hue.saveTheme { id?, name, colors, kelvin, brightness }`** makes a theme of the owner's (the next `own-<n>`), or changes one given its id. A built-in id is refused (`built_in`: save it as a new one), and so is an own id that doesn't exist (`unknown_theme`). There are at most 50.
- **`hue.deleteTheme { id }`** deletes one of the owner's; a built-in one is refused. An animation already running with it keeps its colours, which it copied when it started.

## Animations (#938)

An animation keeps a room's lights moving until it is stopped: `hue.startEffect { room, effect, theme?, speed, minutes? }`, then `hue.stopEffect { room, restore }`. Room `"0"` is every light. The speed is `slow`, `medium` (the default) or `fast`.

| Animation   | What the lights do                                                                                                                                                                     |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `drift`     | Each colour light glides through the theme's colours, a share of a step behind the light before it: 20, 10 or 4 seconds a step. The white-only lights take its white. Needs a `theme`. |
| `aurora`    | The same through greens, teals and violets, with the brightness drifting a little around 60%. White-only lights take a cold white.                                                     |
| `breathe`   | The room's brightness swells past its own level and fades well under it, colours untouched: one group write every 6, 4 or 2 seconds. A room with no light on comes on for it.          |
| `candle`    | A warm, low flicker, each light on its own: deep amber on colour lights, 2000–2300 K on white-only ones, a new level every 1 to 4 seconds.                                             |
| `party`     | Saturated colours hopping every 4, 2 or 1 seconds; neighbouring lights never share a colour, and no light keeps its colour from one hop to the next.                                   |
| `colorloop` | The bridge's own loop through every colour, sent once to each colour light. Stopping it sends `effect: none` first, put back or not.                                                   |
| `sunrise`   | Over `minutes` (20 by default): dim deep red, orange, amber, then bright warm white (2700 K). Then it ends and the room stays on that last look.                                       |

- **Starting.** It is refused (`{ started: false, reason }`) for a room under a lock (`locked`), a room with no reachable light (`no-lights`; colorloop needs a colour light), `drift` without a theme (`needs-theme`) or with one that doesn't exist (`unknown-theme`). Otherwise the room's reachable lights are kept as they are now (their snapshot) in `hue_effects`, and the animation starts within a second. A start in a room already running one replaces it but keeps the first one's snapshot, so a stop still puts the room back as it was before any of them. A start over lights another room's animation holds (a zone and its room, or every light) ends that one: it takes the saved states of the lights it shares as the originals, and that animation's other lights go back, so none is left frozen mid-step.
- **On and off.** Only a run's first step turns its lights on (breathe: its first group write); later steps leave `on` out, so a light switched off since (the Hue app, a switch, a hold ending) stays off, and the bridge refuses the rest for it. When a reading after that first step finds every reachable light of the run off, the animation ends there, not put back.
- **`minutes`** on any animation but sunrise stops it by itself after that long, putting the lights back. An end the job finds more than a minute late (the PC slept, core was stopped) is missed: the animation goes without putting anything back, and sunrise without its last look, so no light changes hours later.
- **Stopping.** `hue.stopEffect { room, restore = true }` ends the room's animation (room `"0"`: every one) and, with `restore`, puts each saved light back: on or off, brightness, and its colour or white, as a lock's restore does. It answers `{ stopped: false }` when nothing ran there.
- **Another change ends it.** `hue.apply`, `hue.set`, `hue.paint`, `hue.mood`, `hue.cue`, `hue.applyTheme`, `/hue` and the alert's Turn off first end every animation over the lights they change (room `"0"` ends every one), without putting them back, so the change lasts; the animation's other lights go back. `hue.lock` ends the animations over its lights first and puts them back, so the lock saves the room's real look; an animation whose room is locked otherwise ends unrestored at the next tick.
- **The bridge's limits.** A bridge carries about 10 light writes and 1 group write a second. The job `hue.effects` runs every second and sends at most 8 light writes and 1 group write, over every room together: the lights that have waited longest go first, and the rest wait a second. Each write's transition is about as long as the light's step, so the lights glide; a light's first step reaches the animation within 2 seconds. Stopping and themes send their writes 10 a second.
- **Restarts.** Each step is worked out from the time since the start, the light's place in the room and a hash, so nothing random is stored and the job picks every animation up again after a restart. When each light is next due is kept in memory only, so after a restart every light is due at once, and no light is turned on again. With no animation running, the job does nothing and reads nothing.
- **The dashboard** lists the running animations in `effects`: `{ room, effect, theme, speed, startedAt, endsAt }`.

## Actions

| Action            | Tool | What                                                                                                                                |
| ----------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `hue.status`      | yes  | v0.1's `hue_status`: rooms and zones (all/some/off, brightness), lights with their room and kind, and scene names with their room.  |
| `hue.set`         | yes  | v0.1's `hue_set`: a room, zone or light by name (or "all"), on/off, brightness in %, or a scene; reads the change back.             |
| `hue.paint`       | yes  | Sets lights one by one, with no AI: on/off, brightness in %, and a colour (#rrggbb, to xy in its gamut) or a white (kelvin).        |
| `hue.mood`        | no   | v0.1's `hue_mood`: Claude turns a description into a state per light (Sonnet 5.5, effort low, `core:hue`); applied light by light.  |
| `hue.dashboard`   | no   | What the widget shows.                                                                                                              |
| `hue.apply`       | no   | The widget's changes to one room or light: on/off, brightness, colour (hue and saturation), white, or a scene.                      |
| `hue.switchAll`   | no   | The card's power button: off saves the lights that are on and turns every light off; on puts them back as they were.                |
| `hue.lightFor`    | no   | For automations: a room or zone on for 1–120 minutes (brightness optional), held in `hue_holds`; a room already on is left alone.   |
| `hue.rooms`       | no   | The rooms and zones as `{ choices: [{ id, label }] }`, for an automation's room setting.                                            |
| `hue.sensors`     | no   | The motion sensors and buttons as `{ choices: [{ id, label }] }`, for an automation's sensor setting; `kind` keeps one.             |
| `hue.lights`      | no   | Every light as `{ choices: [{ id, label, room, kind, reachable, locked }] }` (at most 200): `locked` while an active lock holds it. |
| `hue.lock`        | no   | Holds a room, a zone or single lights in a colour, until `hue.unlock` (see "Locks"); `may: ask` until the owner says `auto`.        |
| `hue.unlock`      | no   | Ends one lock by its key; the room's last one puts every light back from its snapshot. An unknown key changes nothing.              |
| `hue.unlockAll`   | no   | Ends every lock and puts every locked room back: the kill switch.                                                                   |
| `hue.cue`         | no   | One breath (`short`) or 15 seconds (`long`) of the bridge's alert on a room, with no state change; not on a room under a lock.      |
| `hue.themes`      | no   | The light themes: the built-in ones, then the owner's (see "Themes").                                                               |
| `hue.applyTheme`  | no   | Paints a room (or every light) in a theme; refused on a room under a lock.                                                          |
| `hue.saveTheme`   | no   | Makes or changes one of the owner's themes; a built-in one can't be changed.                                                        |
| `hue.deleteTheme` | no   | Deletes one of the owner's themes; a built-in one can't be deleted.                                                                 |
| `hue.startEffect` | no   | Starts an animation in a room (see "Animations"), keeping its lights' states first.                                                 |
| `hue.stopEffect`  | no   | Stops a room's animation and, unless told not to, puts its lights back.                                                             |

Silas's tools never call AI (#138): Silas picks the colours itself and sets them with `hue.paint`, and `hue.mood` serves the widget's mood box only. `hue.paint` turns `#rrggbb` into CIE xy (sRGB gamma, then Philips' wide-gamut D65 matrix, the inverse of the widget's) and moves a colour the light can't show to the nearest point of its gamut: the corners the bridge reports, else its gamut type (A, B or C), else Gamut C. Kelvin becomes mireds (1,000,000 / K) within the light's white range. It refuses a colour for a light that shows only whites or brightness, checks every light before changing any, skips unreachable ones and reads the result back.

## Events, jobs, command and alert

- **`hue.updated`:** the dashboard, sent when anything it shows changes, and at least once a minute while the bridge answers, so an automation's "at most 5 minutes old" means the bridge was read lately. A failing bridge's state isn't sent again.
- **Automations** (#109), shipped off; the owner switches them on and sets them in settings:
  - `hue.allOffLate`: at `time` (23:30 by default), `hue.set` turns every light off, if the latest `hue.updated` (at most 5 minutes old) has a light on.
  - `hue.roomOnAtSunset`: at sunset plus `offset` minutes (−15 by default), `hue.apply` turns the chosen `room` on, if the latest `hue.updated` has every light off. The room is a required choice from `hue.rooms` with no default.
- **`hue.roomSwitched`** (a named event, ADR-0026; not retained): the poll saw a room or zone go from all off to on, or back to all off. `{ roomId, type, on, at }`: the bridge's group id (never its name), `Room` or `Zone`, whether it's on now, and when the poll saw it. The first poll on a new home reports every room that is already on.
- **`hue.lockChanged`** (a named event; not retained): a room's (or a lock set's) first lock started, or its last lock ended and its lights are back. `{ roomId, locked, at }`: the bridge's group id, or the set's own `set-…` id, never a name, a lock's key or its snapshot.
- **`hue.poll`:** every 10 seconds (a quiet job: its runs log at debug). It reads `/groups` and `/lights`, ends due holds, keeps the locked rooms (and puts back ended ones), and reads the scene list every 10 minutes (each room scene's light states only when the scene changed). Then it keeps the on-for times and checks the alert, and last reads the sensors (see "Sensors and buttons").
- **`hue.effects`:** every second (a quiet job), steps the running animations within the bridge's limits, and ends those due to end or whose room is locked; with none running it does nothing (see "Animations").
- **`/hue`:** `on`, `off` or a scene name, as v0.1's. With nothing after it, it offers On, Off and up to 12 scenes as buttons.
- **`hue.onTooLong`** (ADR-0015): for each room (not zone) on longer than `hours` (3 by default; 0 never asks), one message: "💡 **Den** has been on for 3h 5m. Turn it off?", with Turn off, Snooze and "Keep on until I turn it off". Turn off resolves it; Snooze holds it back for `snoozeMinutes` (60 by default); Keep mutes it until the room is seen off. Its switch and options are on the hub's Silas page and in `cli alerts`.

## Sensors and buttons

The poll reads `/sensors` after the lights (#511), in a try of its own: a failed read is logged once and leaves the lights and the locks as the poll left them. It keeps each sensor's last `lastupdated` and button code in memory only, and the first poll after core starts only records them, so a restart never replays an old press or motion.

- **`hue.motion`** (a named event; not retained): a motion sensor (`ZLLPresence`) reported motion since the last poll. `{ sensorId, at }`: the sensor's bridge id (never its name) and the bridge's time of it, in UTC.
- **`hue.buttonPressed`** (a named event; not retained): a button of a dimmer switch or smart button (`ZLLSwitch`) or a Hue tap (`ZGPSwitch`) was pressed. `{ sensorId, button, at }`: the bridge id, the button's number (1 to 4, from `buttonevent`: a `ZLLSwitch` sends `<button>00<phase>`, the tap 34, 16, 17 and 18) and the bridge's time of it.
- **About 10 seconds:** the bridge is polled, so a press or motion is seen within about 10 seconds, and the poll sees only each sensor's latest code. A press is sent once, on the first poll that sees any code of it; a hold seen over several polls is one press. Two presses within one poll are seen as one.
- **`hue.sensors`** lists the motion sensors and buttons by their bridge names, for an automation's setting in the hub; `{ kind: "motion" }` or `{ kind: "button" }` keeps one kind. No automation ships for them.
- The v2 event stream would see each press at once; it stays a later call, for the reasons below.

## Polling, not the v2 event stream

The roadmap asked whether to move to the bridge's v2 API and its event stream instead of polling. Not now:

- v2 is HTTPS only, behind the bridge's own certificate authority, and has a different resource model (rooms → devices → light and grouped_light services). The port would no longer match v0.1.
- One 10-second poll of a bridge on the home network is cheap, and the alert needs minutes, not seconds.
- The only cost is that a change made elsewhere (the Hue app, a switch) shows up within 10 seconds instead of at once.

The bridge calls are all in `server/bridge.ts`, so a later move to v2 stays inside this plugin.

## Differences from v0.1

- **One poller:** core reads the bridge every 10 seconds whether or not the widget is open, and keeps the on-for times from that. v0.1's hub did so every 2 minutes, so on-for times are now a little more precise.
- **Lights' on-for times** aren't kept: v0.1's hub kept them, but nothing showed them.
- **A failed "Turn off"** is answered in a message of its own and the alert keeps its buttons, so it can be tried again. v0.1 replaced the alert with the error.
- **The colour picker** opens under the room's row; widget windows can't open windows of their own.
- **Mood:** the same prompt, but Claude answers through structured output, so a malformed answer is refused instead of half-applied.
