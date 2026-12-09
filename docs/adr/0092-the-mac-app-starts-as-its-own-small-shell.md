# 0092. The Mac app starts as its own small shell

- Status: Accepted; refines [0019](0019-one-hub-many-screens.md)
- Date: 2026-12-09
- Deciders: the owner, drafted by Claude

## Context

ADR-0019 makes the Mac a screen: it reaches the hub on the Windows PC over the private network (Tailscale's HTTPS name, `tailscale serve`, then core's screens listener on loopback), pairs once for a device token and loads the pages core serves. It starts no core and holds no data home. Issue #76 planned that as a second mode of the one Tauri shell, `apps/desktop`.

That shell is Windows through and through. Its window code (`scene.rs`, `windows.rs`, `selftest.rs`, about 8,500 lines) makes about 85 Win32 calls: the desktop-level console windows, the subclass, monitors, the job object, the self-test's probes. A second mode in it means moving each of those behind a platform facade. Two things make that a poor first step:

- **Nobody could check the Windows side.** The console is the app the owner uses every day. A refactor of that size needs the self-test and the desktop checklist run by hand on the PC, screen by screen, and a regression lands in the owner's daily app.
- **Nobody could check the Mac side.** The console's Mac behaviour (windows at desktop level, Spaces, the console's regions on a Mac's displays) can only be verified on a Mac, and there is none at hand. CI's macOS runner can compile and test it, not look at it.

What the owner asked for is smaller: use Silas Portals from the Mac.

## Decision

1. **A new, small crate, `apps/screen/src-tauri`,** is the Mac app. It is remote-only: no core, no Node, no data home. It holds the hub's address and the device's name in a settings file in its own app-data folder, and the device token in the OS key store only (the Keychain; Credential Manager when it runs on Windows for dev), one entry per hub origin.
2. **It shows the hub window, not the console:** `<hub>/hub.html`, the pages core serves, in a window with a native title bar. Its page gets a child token minted for that window through an init script in the main frame only; the token is revoked when the window closes, and leftovers are revoked at start. No Tauri capability names the hub window or the hub's origin, so the hub's page gets no app commands, and navigation outside the hub's origin is blocked.
3. **Its own pieces:** a pair window (the one page the app embeds; only its capability allows the `pair` command, so the device token never reaches page script), a menu-bar icon with the hub's status, Open hub, Pair or Unpair, Open at login and Quit, a hotkey that shows or hides the hub window, and no Dock icon.
4. **HTTP in Rust,** HTTPS with certificate checks for every host but loopback, where plain HTTP is allowed for dev and tests.
5. **The same pins as the Windows shell:** Tauri and its plugins at the same exact versions, the same Rust toolchain channel. Its own `Cargo.lock`, `deny.toml` and identifier (`com.silasportals.screen`, so it never meets the Windows app's single instance).
6. **Built by hand into an app bundle:** `pnpm screen build` on a Mac assembles `Silas Portals.app` (the binary, an `Info.plist` with `LSUIElement`, an `.icns` from the placeholder icon), signs it ad hoc and zips it. CI's "screen app (macOS)" job builds it on GitHub's Apple silicon runner and keeps the zip as an artifact. It is not notarized.

## Consequences

- The Windows app cannot break: nothing in `apps/desktop` changes.
- The Mac gets the hub's pages, not the console. Widgets as separate windows, the scene and the command bar stay Windows-only until the console is ported.
- Two crates share pins. A Tauri upgrade moves both in one PR, and both CI jobs must pass.
- The app is signed ad hoc only: the owner clears Gatekeeper's quarantine once after downloading it (`apps/screen/README.md`). Notarization needs a paid Apple developer account, and is the owner's call when it matters.
- The contract with core (routes and fields) sits in one module, `apps/screen/src-tauri/src/contract.rs`, so a change on core's side moves one file.
- Revisit when the console comes to the Mac: then the platform-free parts of the Windows shell (`layout.rs`, `grid.rs`) move to a shared crate, and this app either grows into that console or stays the small remote screen beside it.

## Alternatives considered

- **Two modes in one shell (issue #76).** One app, one set of windows, and the console on the Mac in time. It lost for now because the first step is a large refactor of the owner's daily Windows app that nobody can verify on either platform tonight. It stays the direction for the console on the Mac.
- **Tauri's own bundler (`tauri build`, issue #79).** It makes the `.app` and the `.icns` itself, but needs `@tauri-apps/cli`, which is not in the workspace catalog, and the Windows shell builds without it (`bundle.active` is off). The hand-made bundle is about forty lines of `scripts/screen.ts` with the Mac's own `sips`, `iconutil`, `codesign` and `ditto`.
- **The hub's pages in a Mac browser.** No install at all, but the browser would hold the device token in a cookie and there would be no menu-bar status, no hotkey and no login item.
