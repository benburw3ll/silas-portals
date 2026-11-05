# ring

Ring doorbell: the latest snapshot, recent events and their clips, live view over WebRTC, and doorbell, person and motion alerts. A port of v0.1's Ring widget, its Ring server (`widgets\ring\server.mjs` on 127.0.0.1:8765) and the hub's Ring code (`ring_events`, `ring_snapshot`, `/ring`, `watchRing`). Experimental: Ring has no public API, and `ring-client-api` is an unofficial client.

## What it shows

The widget (`ui/index.tsx`) shows the first camera, as v0.1's did: its latest snapshot with the time it was taken and the battery, the 15 latest events (each opens its clip), Go live, Refresh, and the connection. When Ring refuses the stored sign-in, it offers a new one.

## Actions

| Action              | Tool | What                                                                                                                                                                                                                     |
| ------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ring.events`       | yes  | v0.1's `ring_events`: each camera's latest events (8 by default) with v0.1's labels ("Doorbell ring", "Person detected", "Motion (vehicle)", "Motion", "Live view") and the time in the owner's zone ("Nov 4, 3:05 PM"). |
| `ring.snapshot`     | yes  | v0.1's `ring_snapshot`: a fresh snapshot (or, with `fresh: false`, the latest), as `chatPhoto`, which the assistant sends to the chat.                                                                                   |
| `ring.dashboard`    | no   | The widget's data: cameras with their latest snapshots, the 15 latest events, the connection. It takes a fresh snapshot only when one is due (below), never forced, and waits at most 8 s for it.                        |
| `ring.image`        | no   | A snapshot blob, as base64.                                                                                                                                                                                              |
| `ring.takeSnapshot` | no   | The widget's Refresh: a forced fresh snapshot.                                                                                                                                                                           |
| `ring.clip`         | no   | An event's recorded clip as base64 MP4, fetched from Ring once and kept as a blob. 404 "Clip not available. Recorded clips need a Ring Protect subscription." when Ring has none.                                        |
| `ring.liveStart`    | no   | Live view: takes the widget's WebRTC offer (ICE gathered, no trickle) and answers `{ session, answer }` with Ring's SDP. Write mode only.                                                                                |
| `ring.liveEnd`      | no   | Ends a live session. Sessions left open are ended after 15 minutes. Write mode only.                                                                                                                                     |
| `ring.signIn`       | no   | A new Ring sign-in: email and password, answered with `code_needed` (an attempt id and Ring's words on where it sent the 2FA code), then the same with `code` and `attempt`. Write mode only.                            |

## Events, jobs, alerts, command

- **Event:** `ring.updated` (`what`: `events`, `snapshot`, `connection` or `cameras`), not retained: the widget reads the dashboard again.
- **Jobs:**
  - `ring.import` (shadow mode, every minute): cameras, the last 30 events of each, and v0.1's cached snapshot from v0.1's server.
  - `ring.poll` (write mode, every minute): cameras and the last 30 events of each from Ring, then the alerts. It is the only trigger, as v0.1's `watchRing` was: `ring-client-api`'s push receiver is switched off (it fails on Node 26, and v0.1 never used it).
- **Alerts** (ADR-0015, write mode only; all on by default, like v0.1's `ring_ding`, `ring_person`, `ring_motion` and `ring_server_down`):
  - `ring.doorbell`, `ring.person` and `ring.motion`, keyed by event id: a ding, motion where Ring saw a person (`human` or `person`), or other motion that is new to the table and at most 15 minutes old. The text is v0.1's ("🛎️ Doorbell ring — <camera> at <time>", "🚶 Person detected — …", "👀 Motion — …"), with a forced fresh snapshot as the photo (one per camera and poll), or without one if that fails. An alert the owner switched off still takes that snapshot: `ctx.alerts` can't tell the plugin it's off.
  - `ring.connectionDown`, keyed `server`: "Ring connection down: <reason>" after two failed reads in a row, or "Ring needs a new sign-in with 2FA: open the Ring widget." when Ring refuses the token (or none is stored). Resolved with "Ring is reachable again."
- **Command** (ADR-0014, v0.1's): `/ring snap` (the latest snapshot, or a fresh one when it's due), `/ring snap new` or `force` (a fresh one), `/ring events` (8 per camera); anything else shows the usage. Snapshot replies carry the photo, "📷 <camera> — <time> · battery N%", and the buttons 🔄 Fresh snapshot and 📋 Events.

## Data

- **Tables:** `ring_cameras` (in Ring's order), `ring_events` (`source`: `v0.1` or `core`; dropped after 90 days with their clips), `ring_snapshots` (the latest per camera: blob, when it was taken, when one was last tried), `ring_clips` (event → blob) and `ring_state` (the connection and the last read).
- **Blobs** (ADR-0016): snapshot JPEGs (only the latest per camera is kept) and clip MP4s.
- **Secret:** `ring.token`, v0.1's `ring-token.json` as it is (`{ refreshToken, updatedAt }`), written only with `rotate`.

## Shadow and write mode

- **Shadow** (until `cli plugins mode ring write`): v0.1's Ring server holds the only Ring client, because Ring's refresh token rotates and two clients would fight over it. The plugin reads its API read-only (`/api/cameras`, `/api/history/:id`, `/api/snapshot/:id`, `/api/clip/:cam/:event`) and never makes a Ring client. It reads it only while `WIDGETBUTLER_LEGACY_ROOT` is set, like every importer, so a dev core never reads the doorbell. A snapshot is stored only when v0.1's `X-Snapshot-Time` changes; Refresh and fresh snapshots ask v0.1 with `?force=1`; clips come through v0.1's redirect. Core refuses live view and sign-in, and sends no alerts or commands (v0.1 does).
- **Write:** core's own `ring-client-api` client, made once per core run from `ring.token`, with v0.1's options (cameras re-read every 5 minutes, debug off). Every call has its own time limit (the library retries unanswered requests forever), and the client is made afresh after three failed reads in a row. Its log lines go to the plugin log without tokens, emails, URLs or camera names.

## The token and a new sign-in

- **Handover:** at the cutover, `cli secrets import-legacy --with-ring-token` (with v0.1's ring widget and Ring server stopped) copies `ring-token.json` into `ring.token`.
- **Rotation:** Ring hands out a new refresh token with every sign-in refresh. Each one is stored at once with `ctx.secrets.rotate`, from `onRefreshTokenUpdated`.
- **Refused token:** when Ring answers the refresh with an error, `ring-client-api` drops the token and throws "Refresh token is not valid". If Ring's answer was a 4xx, the connection becomes `reauth_needed` and Ring isn't called again until a different token is stored; a 5xx or 429 counts as Ring being down. The widget offers the sign-in (`ring.signIn`): the email and password go to Ring only, Ring sends a 2FA code, the second call brings it, and only the new token is kept. The half-done sign-in waits in memory for 10 minutes; email, password and code are never logged or stored.

## Snapshots and the battery

v0.1's rule: a battery camera wakes up for every fresh snapshot, so it gets one at most once an hour, counted from the last try (failures back off too); a wired one every 25 s. Only a forced snapshot skips the wait: Refresh, `/ring snap new`, `ring.snapshot`, and one per alert. In shadow mode, v0.1 applies the rule itself, and the plugin asks for its cached snapshot once a minute (and from the widget at most every 25 s); like v0.1's widget did while visible, that may make v0.1 take its hourly fresh one.

## Differences from v0.1

- **Live view is WebRTC in the widget**, straight between WebView2 and Ring, instead of ffmpeg's MJPEG in an Edge window. No ffmpeg is installed (a stub stands in for `ffmpeg-for-homebridge`).
- **Clips are kept** as blobs after the first view, instead of a redirect to Ring every time.
- **The first camera** is the widget's, as in v0.1; the tool, the dashboard and `/ring events` list them all.
- **The connection alert** waits for two failed reads in a row (v0.1 checked its own local server, which rarely blips; Ring's cloud does), and says when a new sign-in is needed.
- **Times** are in the owner profile's time zone, not a fixed one.
