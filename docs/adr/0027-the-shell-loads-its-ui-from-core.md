# 0027. The shell loads its UI from core

- Status: Accepted
- Date: 2026-11-06
- Deciders: Benny, drafted by Claude
- Records: #204 (milestone N2, "A new portal in a day"). Supersedes the line of ADR-0019 that the hub's own windows keep the UI built into the shell.

## Context

- The shell embedded `apps/ui/dist` (`frontendDist` in `apps/desktop/src-tauri/tauri.conf.json`). A widget's React code is compiled into that UI, so every change to how a widget looks needed a Rust build and a full install that stops the shell.
- Since #198 a build that differs only in `core\` installs in seconds while the shell runs (`shell.json`, `core.hold`, `--restart-core`).
- Core listens on `127.0.0.1` only, refuses any Host but `127.0.0.1:<port>` and `localhost:<port>`, and any Origin but the app's (`http://tauri.localhost`) and dev servers. Each window gets its own token in an init script (`window.__WB__`); the hub's is admin.
- A page in a shell window has that window's Tauri IPC: the widget commands for a widget window (`capabilities/widget.json`), none for the hub. Whatever loads in a window gets them.
- Core binds a free port at each start. While core is down or restarting, any local program could bind that port and answer in its place.

## Decision

**Core serves the built UI on its loopback port** (`apps/core/src/http/ui.ts`): `hub.html`, `widget.html` and their files, from `apps/ui/dist` when core runs from source. `scripts/bundle-core.ts` builds the UI and copies it into the bundle, so it ships in `core\`. HTML is never cached, Vite's hashed files under `/assets/` are cached as immutable, only files of known types are served, and paths that leave the folder are refused. No new listener: #75 and #103 own every other one.

**The windows keep the app's origin.** The shell answers the app's own protocol (`tauri`, `http://tauri.localhost` on Windows) itself, in place of Tauri's built-in handler (`apps/desktop/src-tauri/src/ui.rs`), and fetches each file from core. So the window URLs, their capabilities (local, no remote URL), core's allowed origins and the tokens in init scripts don't change.

**Only the shell's own core.** The shell asks core for a file only while that core runs (the one it started and found healthy), and with a fresh nonce each time. Core answers with an HMAC-SHA256 over the nonce, the path, the status, the content type, the caching, the content security policy and the body, keyed with the bootstrap token the shell gave it at spawn. The token is never sent over the socket; it sits in core's environment from spawn until core reads and deletes it at start (`main.ts`), and in `pnpm dev`, which has no shell, Vite's `/__wb/boot` hands it to the dev pages. It was already core's admin token, so a program running as the same user that could read it could already do more with it: signing widens nothing. The shell checks the proof with Windows' CNG and relays only the signed headers. Anything unsigned, wrongly signed, cut off or chunked is refused.

**One policy, from core.** Every page carries core's content security policy: scripts, styles, fonts and images from the page's own origin, the page's own `<style>` blocks by their hashes (where Tauri gave them nonces), connections to its origin and to `127.0.0.1:<this core's port>` only, no objects, no base or form targets. It is the embedded UI's effective policy with the port pinned. A page without one is refused. Core owns it, so a UI that needs a change to it still installs without a Rust build, and the smoke test fails on any violation.

**A fallback page in the exe.** While core is down, or an answer is refused, a window that loads gets `fallback.html`, the one page the exe embeds (`frontendDist`), under Tauri's own policy. It says it waits for core, asks for its page again every second through the same protocol (answered from memory while core is down), and loads it once core serves it. The hub can now open while core is down, on that page. When core comes back the windows are reopened with new tokens, as before.

**The shell stamp leaves the UI out.** `shell.json` hashes the shell's sources (the fallback page included) and the compiler, no longer `apps/ui/dist`. A change to the UI or a plugin's widget is a change in `core\` only, and installs as one.

## What a page can reach, served vs embedded

|                           | Embedded (before)                                          | Served by core (now)                                                                                       |
| ------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Origin                    | `http://tauri.localhost`                                   | The same                                                                                                   |
| Where the bytes come from | The exe                                                    | The shell's own running core, each answer signed for the shell                                             |
| Tauri IPC                 | The window's capability                                    | The same: widgets their four commands, the hub none                                                        |
| Token                     | `window.__WB__`, per window                                | The same                                                                                                   |
| Connections               | Any `127.0.0.1` port, http and ws                          | Its origin and this core's port only                                                                       |
| Scripts and styles        | The exe's files; inline `<style>` blocks by Tauri's nonces | Core's files; inline `<style>` blocks by their hashes                                                      |
| Images and fonts          | Its origin, and `data:` images                             | The same                                                                                                   |
| While core is down        | The page loads; its calls fail                             | The fallback page from the exe; it asks only the shell (a `HEAD` for its own page each second), never core |

## Consequences

- **Easier:** a widget or hub change installs in seconds with the windows on screen. The UI and the API it talks to always come from one build, so they can't drift apart on the hub. `pnpm desktop check` no longer builds the UI.
- **Harder:** a window can't load while core is down; it shows the fallback instead. Loading a page is a loopback round trip per file, a few milliseconds each.
- **Watch:** the signing is the lock against another program on core's port; keep it in both `ui.ts` and `core_api.rs`, with the shared test vector. The custom handler replaces Tauri's built-in one for the scheme `tauri`; check it after a Tauri upgrade (`tauri/src/manager/webview.rs` skips its own when an app registers that scheme). Core's policy is now the windows' policy, so review changes to `cspFor` as security changes.
- **Revisit if:** the screens listener (#75, #99) serves these pages to other devices. It will need its own policy and the device cookie, not this signing.

## Alternatives considered

- **Navigate the windows to `http://127.0.0.1:<port>`:** the windows would get core's origin, which changes with every start. The capabilities would need remote URLs, core would have to accept its own origin, and a page would load from whatever answered on that port unless the shell checked core first and the check couldn't go stale.
- **The shell reads `core\ui\` from disk:** no network and no signing, but core would no longer be what serves the UI, the dev and bundle paths would need the shell to know core's layout, and the same pages couldn't serve other screens later (#99).
- **Keep embedding the UI:** every widget change stays a Rust build and a full install, which is what N2 removes.
