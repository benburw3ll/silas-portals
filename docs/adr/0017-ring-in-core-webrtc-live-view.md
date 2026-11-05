# 0017. Ring runs in core, with live view over WebRTC

- Status: Accepted
- Date: 2026-11-04
- Deciders: Benny, drafted by Claude

> **Since M8 (2026-11-05):** v0.1's Ring server, shadow mode, `cli secrets import-legacy` and `secrets export-legacy` are gone, so the plugin always runs its own Ring client and gets its token from its own sign-in. The rest stands.

## Context

M7 ports v0.1's Ring widget. v0.1 runs a separate Node server on 127.0.0.1:8765 (`widgets/ring/server.mjs`) that holds one `RingApi` from ring-client-api, an unofficial client for Ring's private API. The widget, the hub's tools and the hub's alerts all go through that server.

- **Live view** is MJPEG: ring-client-api's `streamVideo` pipes Ring's stream through ffmpeg. The ffmpeg build comes from ffmpeg-for-homebridge, which ring-client-api pulls in through `@homebridge/camera-utils`. Those builds are GPL, which the roadmap keeps out of what we ship.
- **ring-client-api also offers a browser path:** `createSimpleWebRtcSession()` posts the browser's SDP offer to Ring and returns Ring's answer, and the media then flows between the browser and Ring. Some Ring answers are reported to be rejected by strict browsers, so it had to be tried on the real doorbell first.
- **The refresh token rotates** on every refresh, and only one client may hold it. Port 8765 is v0.1's until the cutover.
- **Plugins are compiled into core** (ADR-0006). Core has no handler for unhandled rejections: if it dies, the desktop shell restarts it after a backoff.
- **ring-client-api 14.3.0 lists Node ≤ 24**, and the repo installs with `engineStrict` on Node 26. v0.1's server has run it on Node 26 since November.

**The spike (2026-11-04).** v0.1's Ring server was stopped through its hub. A stand-in on 8765 served v0.1's endpoints with v0.1's own token store, so one client held the token throughout, plus a test page and a signalling endpoint. Then v0.1's server was started again with the stored token. The results, in Chromium (the engine behind WebView2):

- **The offer:** recv-only audio, then video, with a public STUN server. ICE gathering completed within 3 s, and nothing else was needed: the simple session has no trickle ICE.
- **The answer:** Ring answered in about 230 ms, with Opus audio and H.264 video. `setRemoteDescription` took it unchanged, and the connection was up about a second later.
- **The video:** 848×480 at about 15 fps on the battery doorbell. `end()` closed the session.
- **Push notifications fail.** ring-client-api always starts a Firebase push receiver. On this machine it fails to decrypt every message (`ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY` under Node 26). It prints each failure with a bare `console.error`, which bypasses ring-client-api's logger, but nothing crashed. v0.1 never used push: its alerts come from polling the history every minute.

**Inside core's bundle** (checked the same day, with the network blocked):

- **Building:** rolldown bundles ring-client-api without warnings. The push receiver's `.proto` files are compiled in, so nothing is read from disk.
- **Size and memory:** `core.mjs` grows from 2.4 MB to 6.8 MB, and from 22 third-party packages to 104. Core's working set goes from about 101 MB to about 124 MB once the client is loaded.
- **Importing it statically** has side effects at every start of core and the CLI: systeminformation runs `chcp`, and `colors` patches `String.prototype`.
- **When Ring can't be reached,** `getCameras()` never settles. It retries the token request every 5 s, forever.
- **When Ring refuses the token,** `getCameras()` rejects at once, and the client keeps failing until a new one is made.
- **Crash risk:** the only path found to an unhandled rejection is the push receiver's reconnect timer.

## Decision

- **Live view is WebRTC in the widget.**
  - The widget's WebView2 makes the peer connection and sends its offer through the `ring.liveStart` action.
  - Core calls `createSimpleWebRtcSession().start(offer)` and returns the answer.
  - `ring.liveEnd` ends the session, and so does closing or unmounting the widget.
  - Media never passes through core.
- **ffmpeg is gone.**
  - A pnpm override replaces `ffmpeg-for-homebridge` with an MIT stub (`plugins/ring/vendor/no-ffmpeg`) whose path is always `undefined`. So no GPL binary is downloaded or bundled, and the streaming code that needs ffmpeg is never called.
  - Core's bundle step (`pnpm bundle:core`, and so `pnpm desktop build` and CI) checks the licence of every bundled package. It refuses GPL-family, MPL, SSPL, unlicensed or unknown licences. A reviewed exception needs a reason, and it lapses when the version changes.
- **The Ring client runs inside core, in the plugin**, not in a supervised child process.
  - ring-client-api is imported lazily, only when write mode first needs a client, so shadow mode and the CLI never load it.
  - There is one `RingApi` at a time, made from the `ring.token` secret.
  - Each new token from `onRefreshTokenUpdated` is stored with `ctx.secrets.rotate`.
  - The push receiver is switched off: the instance's `registerPushReceiver` is replaced with a no-op before the first `getCameras()`. That also removes the one path to an unhandled rejection that was found.
  - ring-client-api's logger is routed into the plugin's log, with tokens scrubbed.
  - **Timeouts:** every Ring call has the plugin's own timeout, inside an action or job. When one times out, the plugin disconnects that client and makes a new one at the next poll.
- **One owner for the token:**
  - **In shadow mode** the plugin never makes a Ring client. It reads v0.1's server API on 8765: cameras, history, the cached snapshot, a forced snapshot, and a clip's redirect.
  - **At the cutover,** `cli secrets import-legacy --with-ring-token` moves the token. It refuses unless v0.1's `ring` and `ringserver` are stopped, stores the token through `rotate`, and renames v0.1's file to `ring-token.json.migrated`.
  - **A refused token** puts the connection in `reauth_needed`. The plugin then stops calling Ring and raises `ring.connectionDown`. The widget offers a sign-in (`ring.signIn`: email and password, then Ring's 2FA code), which only the owner can do. Nothing but the new token is kept.
- **Alerts come from a one-minute history poll**, as in v0.1 (ADR-0015):
  - `ring.doorbell`, `ring.person` and `ring.motion` are keyed by event id, with a fresh snapshot as the photo. Only events new to the table and at most 15 minutes old alert, so the cutover sends nothing old.
  - `ring.connectionDown` is keyed `server`.
- **Snapshots and clips live in `ctx.blobs`.** Blobs now also accept MP4 (M7.2). The widget gets them only through actions, with core's token. A clip is fetched from Ring once, the first time it's opened.
- **`.pnpmfile.cjs`** relaxes ring-client-api 14.3.0's `engines` to Node ≥ 20. Nothing else about it changes. Remove it once a release lists Node 26.
- **The manifest marks the plugin `experimental`,** because Ring's API is unofficial.

## Consequences

- **Easier:**
  - There's no second process or port, no IPC and no second bundle entry.
  - The token never leaves core's secret store.
  - Port 8765 is free after M8.
  - Live view needs no transcoding and adds no CPU in core.
- **Harder:**
  - A crash inside ring-client-api would take core down with it. The shell would bring it back after a backoff, with Telegram and every widget, but it would still be an outage.
  - ring-client-api adds 82 packages to core's bundle (4.4 MB), and about 23 MB to core's memory in write mode.
- **Watch:**
  - Core's log for Ring errors and restarts after the cutover.
  - Core's memory against ADR-0010's figures.
  - Ring changing its private API, which would break the plugin without notice.
- **Revisit:**
  - **Core restarts because of Ring, or Ring grows core's memory:** move the client into a worker thread or a child process behind the same `RingSource` interface.
  - **Push decryption works again** (a newer ring-client-api or push receiver): push-triggered polls would make doorbell alerts near-instant.

## Alternatives considered

- **A supervised child process, like v0.1's server.**
  - **For it:** it isolates crashes.
  - **Against it:** it needs a second bundle entry, an IPC protocol, its own supervision and restarts, and the rotating token crossing process boundaries in both directions. That is a lot for one camera, while ring-client-api's errors are caught or logged rather than thrown.
- **A worker thread.** It isolates crashes more cheaply than a process, but it still needs a separate entry file in the bundle and a message protocol. It's kept as the fallback.
- **A small Ring client of our own,** in place of ring-client-api. It would mean re-implementing Ring's auth, 2FA, hardware ids, sessions and snapshots against an undocumented API. ring-client-api is MIT and maintained, so that would be more risk, not less.
- **Keeping MJPEG live view with a system ffmpeg.** It would mean shipping or requiring ffmpeg and transcoding in core, when the browser can take Ring's WebRTC stream directly.
- **Leaving push on.** It fails on every message here, floods stderr past the logger, and keeps a socket open to Firebase for nothing.
