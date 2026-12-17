# ring

Ring doorbell: the latest snapshot, recent events and their clips, live view over WebRTC, and doorbell, person and motion alerts. A port of v0.1's Ring widget, its Ring server and the hub's Ring code (`ring_events`, `ring_snapshot`, `/ring`, `watchRing`). Experimental: Ring has no public API, and `ring-client-api` is an unofficial client.

## What it shows

The widget (`ui/index.tsx`) shows the first camera, as v0.1's did (#357, `docs/design/v1-screens.md` section 2). Its status line is the camera's name and battery ("Front door · Battery 82%"), or what is wrong with the connection, with a "Live" chip while live view runs. The body is the latest snapshot with the camera's name and the time it was taken, three buttons at its foot, each its own size (#1301), then the three latest events (a ready recording plays on a click; "View all" shows the rest of the 15 and "Show less" folds them back). The buttons:

- **Live view** starts live view in the snapshot's place. It is off while there is no camera or Ring is not connected, and hidden while live view runs, when Stop is the main button.
- **Snapshot** wakes the camera for a new snapshot now (`ring.takeSnapshot`), saying "Waking the camera for a new snapshot…" meanwhile.
- **History** shows all the events, the same as "View all".

While the dashboard is on its way (it may wait for a due snapshot), the body shows what is stored (`ring.dashboard` with `stored: true`: no read of Ring, no snapshot) with its age on the stale badge; "Connecting…" alone shows only before Ring was ever read. In the grown console (ADR-0069) the snapshot takes the pane's width at its own aspect ratio and ten events lie open under it, each still playing its clip, so History has no button there.

When Ring is down its note, and when Ring refuses the stored sign-in (or none is stored) the sign-in card, takes the snapshot's place. Its one-line words (`compact`, #295; nothing draws them since ADR-0039, when the rail's `line` glance took that place) are the battery and the latest event, or "Quiet".

In the desktop scene (#388) its orb is the `door` glyph and its glance view `still` is the latest still: the first camera's snapshot blob, the caption the widget shows and the latest event, built by `latestStill` in `glance.ts`, which the widget's caption uses too. Never live view or a clip. After it comes its own `line` view, the rail's line (#1272, `server/line.ts`): the day's count ("2 camera events.") when the day had events, else when the last one was ("Last motion yesterday", "Last doorbell ring 4 days ago"), and "No data yet" only with no event held.

## Actions

| Action              | Tool | What                                                                                                                                                                                                                                                                                     |
| ------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ring.events`       | yes  | v0.1's `ring_events`: each camera's latest events (8 by default) with v0.1's labels ("Doorbell ring", "Person detected", "Motion (vehicle)", "Motion", "Live view") and the time in the owner's zone ("Nov 4, 3:05 PM").                                                                 |
| `ring.snapshot`     | yes  | v0.1's `ring_snapshot`: a fresh snapshot (or, with `fresh: false`, the latest), as `chatPhoto`, which the assistant sends to the chat.                                                                                                                                                   |
| `ring.dashboard`    | no   | The widget's data: cameras with their latest snapshots, the 15 latest events, the connection. It takes a fresh snapshot only when one is due (below), never forced, and waits at most 8 s for it. With `stored: true` it answers at once with what is stored, reading nothing from Ring. |
| `ring.image`        | no   | A snapshot blob, as base64.                                                                                                                                                                                                                                                              |
| `ring.takeSnapshot` | no   | The widget's Snapshot button: a forced fresh snapshot.                                                                                                                                                                                                                                   |
| `ring.clip`         | no   | An event's recorded clip as base64 MP4, fetched from Ring once and kept as a blob. 404 "Clip not available. Recorded clips need a Ring Protect subscription." when Ring has none.                                                                                                        |
| `ring.liveStart`    | no   | Live view: takes the widget's WebRTC offer (ICE gathered, no trickle) and answers `{ session, answer }` with Ring's SDP.                                                                                                                                                                 |
| `ring.liveEnd`      | no   | Ends a live session. Sessions left open are ended after 15 minutes.                                                                                                                                                                                                                      |
| `ring.signIn`       | no   | A new Ring sign-in: email and password, answered with `code_needed` (an attempt id and Ring's words on where it sent the 2FA code), then the same with `code` and `attempt`.                                                                                                             |

## Events, jobs, alerts, command

- **Events**, none retained:
  - `ring.updated` (`what`: `events`, `snapshot`, `connection` or `cameras`): the widget reads the dashboard again.
  - `ring.ding` (a named event, ADR-0026): the poll found a new doorbell ring at most 2 minutes old (`EVENT_FRESH_MS`), once per ring. `{ cameraId, eventId, at }`: the doorbell's id, Ring's id for the ring, and when it rang.
  - `ring.motion` (a named event): the same for new motion. `{ cameraId, eventId, person, at }`, where `person` says Ring saw a person (`human` or `person`).
  - Both carry ids only, never a camera's name or a photo, and are sent whether or not the matching alert is on. Like every event, one sent while core is down is lost (ADR-0026).
  - The 2 minutes are their own window, apart from the alerts' 15: what an automation does with a ring (a light on) is for now, so a ring found after a restart or a long outage sends no event, though its alert still goes.
  - A ring reaches core up to about a minute late: the poll runs every minute, and the push receiver is off (#169).
- **No automation ships** (#1495). The doorbell-after-dark light that once shipped off was removed, and with it the manifest's `uses` of `hue.lightFor` and `hue.rooms`: nobody had switched it on. The owner makes one by asking Silas (on `ring.ding` while the sun is down, `hue.lightFor` for a room), or as a light rule in the lights portal's body on the doorbell's event. A home that stored it keeps it, off and marked gone.
- **Jobs:**
  - `ring.poll` (every minute): cameras and the last 30 events of each from Ring, then the alerts. It is the only trigger, as v0.1's `watchRing` was: `ring-client-api`'s push receiver is switched off (it fails on Node 26, and v0.1 never used it). A read Ring fails warns in the log each time; with no sign-in stored the poll warns of nothing and the change to signed out is logged once, and a refused sign-in warns once as it comes (#1273).
- **Alerts** (ADR-0015; all on by default, like v0.1's `ring_ding`, `ring_person`, `ring_motion` and `ring_server_down`):
  - `ring.doorbell`, `ring.person` and `ring.motion`, keyed by event id: a ding, motion where Ring saw a person (`human` or `person`), or other motion that is new to the table and at most 15 minutes old. The text is v0.1's ("🛎️ Doorbell ring — <camera> at <time>", "🚶 Person detected — …", "👀 Motion — …"), with a forced fresh snapshot as the photo (one per camera and poll), or without one if that fails. An alert the owner switched off still takes that snapshot: `ctx.alerts` can't tell the plugin it's off.
  - `ring.connectionDown`, keyed `server`: "Ring connection down: <reason>" after two failed reads in a row, or "Ring needs a new sign-in with 2FA: open the Ring widget." when Ring refuses the token, or none is stored after a read once worked (`ring_state.read_at` set). A home that never read Ring gets no alert: the widget says "Not connected" and shows its "Connect Ring" card (#236). Resolved with "Ring is reachable again."
- **Command** (ADR-0014, v0.1's): `/ring snap` (the latest snapshot, or a fresh one when it's due), `/ring snap new` or `force` (a fresh one), `/ring events` (8 per camera); anything else shows the usage. Snapshot replies carry the photo, "📷 <camera> — <time> · battery N%", and the buttons 🔄 Fresh snapshot and 📋 Events.

## Data

- **Tables:** `ring_cameras` (in Ring's order), `ring_events` (`source`: `core`, or `v0.1` for events read before the cutover; dropped after 90 days with their clips), `ring_snapshots` (the latest per camera: blob, when it was taken, when one was last tried), `ring_clips` (event → blob) and `ring_state` (the connection and the last read).
- **Blobs** (ADR-0016): snapshot JPEGs (only the latest per camera is kept) and clip MP4s.
- **Secret:** `ring.token`, v0.1's `ring-token.json` as it is (`{ refreshToken, updatedAt }`), written only with `rotate`.

## The Ring client

Core's own `ring-client-api` client, made once per core run from `ring.token`, with v0.1's options (cameras re-read every 5 minutes, debug off). Every call has its own time limit (the library retries unanswered requests forever), and the client is made afresh after three failed reads in a row, at once the first time; while Ring keeps failing, each next client waits 2, 4, 8 and 16 minutes, then 30 at most (#1207). A read in that wait makes no call: it isn't counted or logged as a failure, and the last real failure stays the connection's line and alert. A timeout within a minute of a network error code in the library's log (`ENOTFOUND`: this PC lost its network) reads "This PC can't reach Ring (ENOTFOUND)." and doesn't grow the wait, so the first read once the network is back makes a new client (#1501). A good read or a new sign-in starts the count over. Its log lines go to the plugin log without tokens, emails, URLs or camera names.

## The token and a new sign-in

- **Rotation:** Ring hands out a new refresh token with every sign-in refresh. Each one is stored at once with `ctx.secrets.rotate`, from `onRefreshTokenUpdated`. A client dropped for failing is still heard (the last three): a refresh it had out that answers later is stored, unless a sign-in's or a newer client's token was stored since.
- **Refused token:** when Ring answers the refresh with an error, `ring-client-api` drops the token and throws "Refresh token is not valid". If Ring's answer was a 4xx, the connection becomes `reauth_needed` and Ring isn't called again until a different token is stored; a 5xx or 429 counts as Ring being down. The widget offers the sign-in (`ring.signIn`): the email and password go to Ring only, Ring sends a 2FA code, the second call brings it, and only the new token is kept. The half-done sign-in waits in memory for 10 minutes; email, password and code are never logged or stored.

## Snapshots and the battery

v0.1's rule: a battery camera wakes up for every fresh snapshot, so it gets one at most once an hour, counted from the last try (failures back off too); a wired one every 25 s. Only a forced snapshot skips the wait: the widget's Snapshot button, `/ring snap new`, `ring.snapshot`, and one per alert.

## Differences from v0.1

- **Live view is WebRTC in the widget**, straight between WebView2 and Ring, instead of ffmpeg's MJPEG in an Edge window. No ffmpeg is installed (a stub stands in for `ffmpeg-for-homebridge`).
- **Clips are kept** as blobs after the first view, instead of a redirect to Ring every time. One too big for a blob (over 25 MB, by its length or while it is read) is refused unread: "That clip is too big to play here."
- **The first camera** is the widget's, as in v0.1; the tool, the dashboard and `/ring events` list them all.
- **The connection alert** waits for two failed reads in a row (v0.1 checked its own local server, which rarely blips; Ring's cloud does), and says when a new sign-in is needed.
- **Times** are in the owner profile's time zone, not a fixed one.
