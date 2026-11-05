# Hue

Philips Hue lights through the bridge on the home network: rooms and zones with a switch and a brightness slider, each room's lights, scenes with their colours, a colour picker, AI mood lighting, and how long each room has been on. It also asks over Telegram whether to turn off a room that has been on too long. It ports v0.1's Hue widget (`widgets/hue`) and the hub's Hue code (`hueTick`, `hueCallback`, `/hue`), in shadow mode until its cutover (ADR-0012).

## Where the data comes from

- **The bridge:** its v1 API over plain HTTP, as v0.1's hub calls it. Its address and key are core's secret `hue.bridge`, copied from v0.1's `secrets\hue.json` by `cli secrets import-legacy`; the plugin reads it with `ctx.secrets.get('bridge')`. The key is part of every URL, so URLs and fetch errors never reach a message or a log.
- **On-for times:** `hue_onsince` (room id, name, since). In shadow mode it mirrors v0.1's `data\hub\hue-onsince.json`, which v0.1's hub keeps; in write mode the poll keeps it: a room seen on gets a time, kept until the room is seen off.

## Actions

| Action          | Tool | What                                                                                                                               |
| --------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `hue.status`    | yes  | v0.1's `hue_status`: rooms and zones (all/some/off, brightness), lights with their room, and scene names with their room.          |
| `hue.set`       | yes  | v0.1's `hue_set`: a room, zone or light by name (or "all"), on/off, brightness in %, or a scene; reads the change back.            |
| `hue.mood`      | yes  | v0.1's `hue_mood`: Claude turns a description into a state per light (Sonnet 5.5, effort low, `core:hue`); applied light by light. |
| `hue.dashboard` | no   | What the widget shows.                                                                                                             |
| `hue.apply`     | no   | The widget's changes to one room or light: on/off, brightness, colour (hue and saturation), white, or a scene.                     |

`hue.set`, `hue.mood` and `hue.apply` change the lights, so core refuses them in shadow mode.

## Events, jobs, command and alert

- **`hue.updated`:** the dashboard, sent when anything it shows changes.
- **`hue.poll`:** every 10 seconds (a quiet job: its runs log at debug). It reads `/groups` and `/lights`, and the scene list every 10 minutes (each room scene's light states only when the scene changed). Then it mirrors v0.1's on-for times (shadow) or keeps them and checks the alert (write).
- **`/hue`:** `on`, `off` or a scene name, as v0.1's. With nothing after it, it offers On, Off and up to 12 scenes as buttons.
- **`hue.onTooLong`** (ADR-0015): for each room (not zone) on longer than `hours` (3 by default; 0 never asks), one message: "💡 **Den** has been on for 3h 5m. Turn it off?", with Turn off, Snooze and "Keep on until I turn it off". Turn off resolves it; Snooze holds it back for `snoozeMinutes` (60 by default); Keep mutes it until the room is seen off. Its switch and options are on the hub's Assistant page and in `cli alerts`.

## Polling, not the v2 event stream

The roadmap asked whether to move to the bridge's v2 API and its event stream instead of polling. Not now:

- v2 is HTTPS only, behind the bridge's own certificate authority, and has a different resource model (rooms → devices → light and grouped_light services). The port would no longer match v0.1, and parity would be harder to check.
- One 10-second poll of a bridge on the home network is cheap, and the alert needs minutes, not seconds.
- The only cost is that a change made elsewhere (the Hue app, a switch) shows up within 10 seconds instead of at once.

The bridge calls are all in `server/bridge.ts`, so a later move to v2 stays inside this plugin.

## Differences from v0.1

- **One poller:** core reads the bridge every 10 seconds whether or not the widget is open, and keeps the on-for times from that. v0.1's hub did so every 2 minutes, so on-for times are now a little more precise.
- **Lights' on-for times** aren't kept: v0.1's hub kept them, but nothing showed them.
- **A failed "Turn off"** is answered in a message of its own and the alert keeps its buttons, so it can be tried again. v0.1 replaced the alert with the error.
- **At the cutover,** v0.1's alert state (an open alert, a snooze, a "keep") isn't brought over: a room still on past its hours is asked about once more, by core.
- **The colour picker** sits inside the room's card; widget windows can't open windows of their own.
- **Mood:** the same prompt, but Claude answers through structured output, so a malformed answer is refused instead of half-applied.

## Shadow and cutover

In shadow mode the widget's controls are off ("Read-only until the cutover"), the actions that change lights are refused, `/hue` stays v0.1's, and no alert is sent. Parity: on the real home, `hue.status` and v0.1's `legacy.hue_status` are compared through core's API (the same bridge, so they must match exactly), and the dashboard's on-for times are v0.1's own. The cutover is in `docs/migration/cutover-template.md`; for Hue it also sets v0.1's `hue_on_hours` to 0, so only core asks.
