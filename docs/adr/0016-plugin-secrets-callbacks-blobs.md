# 0016. Plugin secrets, loopback callbacks and blobs

- Status: Accepted
- Date: 2026-11-04
- Deciders: Benny, drafted by Claude

> **Since M8 (2026-11-05):** v0.1 is retired, so the shadow-mode rules below no longer apply, and the registry no longer refuses v0.1's ports. The rest stands.

## Context

M6 ports v0.1's WHOOP and Physique widgets. Neither fits the plugin context as it stood.

- **Secrets.** WHOOP needs its OAuth client config and a refresh token that changes on every refresh. Core already keeps secrets encrypted, with `rotate()` (ADR-0004), but plugins had no way to reach them. M5's Hue port needs the bridge key the same way.
- **A fixed callback port.** WHOOP's redirect URI must be registered with WHOOP, so it can't use core's random port. v0.1 listens on the registered port only while its login waits. The planned port is 8767. Widgets also can't open a browser.
- **Files.** Physique keeps progress photos and inspiration images. Plugins had tables, but nowhere to keep files.
- **One owner per rotating token.** While a plugin is in shadow mode, v0.1 still refreshes the token. If core refreshed it too, one side would be left holding a dead token.

## Decision

- **`ctx.secrets`** gives a plugin `get`, `has`, `set`, `delete` and `rotate` on its own secrets only.
  - **Names:** a plugin names a secret without its prefix (`tokens`), and core stores it as `<id>.<name>` (`whoop.tokens`). So no plugin reaches another's secrets, or core's.
  - **Reserved ids:** core's Claude keys are under `anthropic.` and its bot tokens under `telegram.`, so both ids are reserved.
  - **Shadow mode:** reads work, but `set`, `delete` and `rotate` are refused (409 `read_only`). That keeps a rotating token with one owner until the cutover.
  - **Values:** they reach only the plugin's own code. They are added to the log scrubber, as before, and never belong in action results or logs.
- **`ctx.loopback.receive({ port, path, url, handle, timeoutMs })`** handles a one-time OAuth callback.
  - **The port:** it must be listed in the manifest's `callbackPorts`. The registry refuses a port outside 1024–65535, a port that is v0.1's (8765, 8766) and a port another plugin declared.
  - **Listening:** core listens only while one sign-in waits: on `127.0.0.1` and `::1`, one sign-in per port, for at most 10 minutes. It answers only to a loopback `Host`.
  - **State:** core makes the OAuth `state` and checks it. A callback with a stale state gets an error page, and the wait goes on.
  - **The browser:** core opens the sign-in URL, which must be https, in the default browser. On Windows that's `rundll32 url.dll,FileProtocolHandler`, with no shell.
  - **The callback:** the first callback with the right state goes to `handle`, whose `{ ok, message }` is shown on a self-contained page (no scripts, never cached). Then the port is closed.
  - **Shadow mode:** refused.
  - **Logs:** the port and the sign-in site only, never the query (it carries the code) or the URL (it carries the state).
- **`ctx.blobs`** gives a plugin `put`, `get` and `delete` for images, in `<data home>\blobs\<id>\`.
  - **Naming:** a blob is named by the SHA-256 of its bytes. Storing the same image twice keeps one copy, so importers stay idempotent.
  - **What's accepted:** JPEG, PNG, GIF and WebP only, told from the bytes themselves, up to 25 MB each.
  - **Shadow mode:** allowed. Like its tables, the folder is the plugin's own, so a shadow import can copy v0.1's images.
  - **Widgets:** they get images through the plugin's actions. There is no blob HTTP route.
- **Elsewhere:** `fakeContext` gets all three (`secrets`, `blobs`, and a `loopback` provider the test plays), and the doctor reports the blobs folder's file count and size.

## Consequences

- WHOOP can refresh its token from core after the cutover, and can't before it.
- Physique's photos move into the data home. **Core's nightly backup covers the database, not `blobs\`.** Photos are copied into the cutover zip. An owner who wants an ongoing second copy sets an export folder (ADR-0013), and the plugin's export job writes them there.
- Plugins on other ports or providers (none planned before M8) declare their own `callbackPorts`.
- **Revisit** when a plugin needs non-image files, or a sign-in that can't redirect to a fixed loopback port (for example a device-code flow).

## Alternatives considered

- **The callback on core's own HTTP server:** core's port is random, and WHOOP needs the redirect URI registered exactly.
- **A permanent listener on 8767:** it would hold the port when nothing is signing in, and v0.1's login would collide with it during shadow mode.
- **The shell opening the browser (`tauri-plugin-opener`):** a Rust dependency and a capability, when only core's sign-in flow needs it.
- **Random blob ids:** an importer would then have to track what it had copied. Content addressing makes re-imports a no-op.
- **Resizing images in core (sharp, jimp):** a native or heavy dependency. The widget can shrink photos with a canvas before upload.
