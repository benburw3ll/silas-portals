# Hue

Philips Hue lights through the bridge on the home network: rooms and zones with a switch and a brightness bar, each room's lights, scenes with their colours, a colour picker, AI mood lighting, and how long each room has been on. It also asks over Telegram whether to turn off a room that has been on too long. It ports v0.1's Hue widget and the hub's Hue code (`hueTick`, `hueCallback`, `/hue`).

## The widget

The **Lights** widget (#356) is one row per room or zone, in the bridge's order, under the status line "Hue · 3 of 4 rooms on" (or "All off"):

- **A row:** a round dot in its lights' own colours (grey when off), the name, its state in muted type ("Warm white · 47% · on 1h 5m", "2 of 3 lights · Blue · 80%", or "Off"), a thin brightness bar and a switch. The bar is the control: a click or drag (or the arrow keys) sets the room's brightness through `hue.apply` when it lets go.
- **A click on the name** opens, under the row, its lights with their switches and colour dots, its scenes and the room's colour picker; a second click folds it, and only one room is open at a time. An unreachable light says "Not reachable" in warning type.
- **At the bottom:** the all-lights switch, the stale badge, and the AI mood box folded behind "Describe a mood".
- **Folded** (#295), the line is the rooms on as "N of M" and the brightest room with its level, or "All off".

## The Lights card in a glance slot

The glance view `rooms` ("Room switches", shape `card`, ADR-0032, #473) is a card the owner can pick for a glance slot in the hub; the free "At a glance" line stays the default. In a slot window of its own, under this portal's token, `cards.rooms` (`ui/index.tsx`) draws up to four rooms in two columns. Each room has its name, cut with an ellipsis, and a switch that calls `hue.apply` the way a row's switch does. A switch shows its new state at once, and the next dashboard puts it right; a refused switch goes back and says why on one line. With more than four rooms, three show and "+N more" opens the widget's body under the slot. Zones are left out, as in the folded line. When the bridge is not set up, the slot's frame says "Needs setup"; when it isn't answering, the card says "Not responding".

## Where the data comes from

- **The bridge:** its v1 API over plain HTTP, as v0.1's hub calls it. Its address and key are core's secret `hue.bridge`, JSON with `bridge` and `username`, stored with `cli secrets set hue.bridge` (the value on stdin); the plugin reads it with `ctx.secrets.get('bridge')`. The key is part of every URL, so URLs and fetch errors never reach a message or a log.
- **On-for times:** `hue_onsince` (room id, name, since). The poll keeps it: a room seen on gets a time, kept until the room is seen off.
- **Holds:** `hue_holds` (room id, end time, and the lights `hue.lightFor` turned on with their brightness, as the bridge showed them right after). Ids and numbers only. They survive a restart.

## Holds (`hue.lightFor`, #160)

- **A light someone turned on is never turned off by a hold.** If any light in the room is on, `hue.lightFor` changes nothing and answers `{ changed: false }`.
- Otherwise it turns the room on (at `brightness` % when given) and stores a hold until now plus `minutes`. A second call while the room still shows what the hold set extends it, never shortens it.
- Each poll compares the room with what its hold set. A room someone changed since (a light switched on or off, the brightness moved) loses its hold at once and stays as they left it. A due hold whose room is unchanged is turned off; a refused turn-off keeps the hold, and the next poll tries again.
- If storing the hold fails, the room is put back off and the call fails, so nothing is left on with no hold to end it.

## Actions

| Action          | Tool | What                                                                                                                               |
| --------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `hue.status`    | yes  | v0.1's `hue_status`: rooms and zones (all/some/off, brightness), lights with their room and kind, and scene names with their room. |
| `hue.set`       | yes  | v0.1's `hue_set`: a room, zone or light by name (or "all"), on/off, brightness in %, or a scene; reads the change back.            |
| `hue.paint`     | yes  | Sets lights one by one, with no AI: on/off, brightness in %, and a colour (#rrggbb, to xy in its gamut) or a white (kelvin).       |
| `hue.mood`      | no   | v0.1's `hue_mood`: Claude turns a description into a state per light (Sonnet 5.5, effort low, `core:hue`); applied light by light. |
| `hue.dashboard` | no   | What the widget shows.                                                                                                             |
| `hue.apply`     | no   | The widget's changes to one room or light: on/off, brightness, colour (hue and saturation), white, or a scene.                     |
| `hue.lightFor`  | no   | For automations: a room or zone on for 1–120 minutes (brightness optional), held in `hue_holds`; a room already on is left alone.  |
| `hue.rooms`     | no   | The rooms and zones as `{ choices: [{ id, label }] }`, for an automation's room setting.                                           |

Silas's tools never call AI (#138): Silas picks the colours itself and sets them with `hue.paint`, and `hue.mood` serves the widget's mood box only. `hue.paint` turns `#rrggbb` into CIE xy (sRGB gamma, then Philips' wide-gamut D65 matrix, the inverse of the widget's) and moves a colour the light can't show to the nearest point of its gamut: the corners the bridge reports, else its gamut type (A, B or C), else Gamut C. Kelvin becomes mireds (1,000,000 / K) within the light's white range. It refuses a colour for a light that shows only whites or brightness, checks every light before changing any, skips unreachable ones and reads the result back.

## Events, jobs, command and alert

- **`hue.updated`:** the dashboard, sent when anything it shows changes, and at least once a minute while the bridge answers, so an automation's "at most 5 minutes old" means the bridge was read lately. A failing bridge's state isn't sent again.
- **Automations** (#109), shipped off; the owner switches them on and sets them in settings:
  - `hue.allOffLate`: at `time` (23:30 by default), `hue.set` turns every light off, if the latest `hue.updated` (at most 5 minutes old) has a light on.
  - `hue.roomOnAtSunset`: at sunset plus `offset` minutes (−15 by default), `hue.apply` turns the chosen `room` on, if the latest `hue.updated` has every light off. The room is a required choice from `hue.rooms` with no default.
- **`hue.roomSwitched`** (a named event, ADR-0026; not retained): the poll saw a room or zone go from all off to on, or back to all off. `{ roomId, type, on, at }`: the bridge's group id (never its name), `Room` or `Zone`, whether it's on now, and when the poll saw it. The first poll on a new home reports every room that is already on.
- **`hue.poll`:** every 10 seconds (a quiet job: its runs log at debug). It reads `/groups` and `/lights`, ends due holds, and reads the scene list every 10 minutes (each room scene's light states only when the scene changed). Then it keeps the on-for times and checks the alert.
- **`/hue`:** `on`, `off` or a scene name, as v0.1's. With nothing after it, it offers On, Off and up to 12 scenes as buttons.
- **`hue.onTooLong`** (ADR-0015): for each room (not zone) on longer than `hours` (3 by default; 0 never asks), one message: "💡 **Den** has been on for 3h 5m. Turn it off?", with Turn off, Snooze and "Keep on until I turn it off". Turn off resolves it; Snooze holds it back for `snoozeMinutes` (60 by default); Keep mutes it until the room is seen off. Its switch and options are on the hub's Assistant page and in `cli alerts`.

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
