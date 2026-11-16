# apps/desktop: the desktop shell

The Silas Portals Windows app: a thin Tauri 2 shell (ADR-0001, ADR-0010). It owns the tray, the hotkey, autostart, single-instance, the windows and core's lifetime, and nothing else. Everything the widgets show and do comes from core (`apps/core`), and so do the windows' pages: the UI app (`apps/ui`), which core serves (ADR-0027).

## What it does

- **Core:** starts `node core.mjs` with the data home, a fresh admin token and a stdin lifeline, in a Job Object that kills core however the shell ends. If core exits, it's restarted after 0.5 s, then longer while it keeps failing (up to 30 s), and every window is reopened against the new core.
  - **Restart on purpose:** the tray's "Restart core" or `SilasPortals.exe --restart-core` stops core cleanly (ended after 5 s) and starts it again at once. The windows stay up and reconnect.
  - **Hold:** while `<home>\core.hold` is there and was written within 2 minutes, no core is started. A core-only install (#198, [docs/install.md](../../docs/install.md)) holds core, asks for a restart, swaps `core\` and lets go, so core never starts from a half-swapped folder.
- **Pages** (`ui.rs`, #204): the windows load the app's own URLs (`http://tauri.localhost/…`), and the shell answers them itself, in place of Tauri's built-in handler, with files it fetches from core. The UI isn't in the exe, so a UI change installs with `core\` alone.
  - Only from the core this shell started, while it runs: each request carries a fresh nonce, and core signs its answer with the bootstrap token (`core_api.rs`, `ui_file`). An unsigned answer, or a page without core's content security policy, is refused.
  - **Fallback:** while core is down, or an answer is refused, a page is `fallback/fallback.html`, the one page in the exe (`frontendDist`, under `tauri.conf.json`'s policy). It says it waits for core, asks for its page again every second, and loads it once core serves it. The hub opens on it while core is down; when core is back, every window is reopened with its token.
- **Widget windows:** one per plugin with a widget (`GET /v1/plugins`), loading `widget.html#/<plugin>`.
  - Each window gets its own token from core, `plugin:<id>`, which lives in core's memory only. An init script injects it as `window.__WB__`.
  - The Win32 subclass (`win/subclass.rs`) keeps them out of the taskbar, Alt+Tab and Task View and below every other window. They're shown with `SW_SHOWNOACTIVATE`, never Tauri's `show()`, which takes the user's focus.
  - Each is sized to its widget: the page reports its size with the `widget_fit` command (`apps/ui/src/shell.ts`).
  - A compact widget shows one line (`WidgetFrame`'s `compact` slot, #295) and grows to its full body while the mouse is over it, then folds back; the window follows through `widget_fit`.
  - Widget windows may call four commands, each only for their own window (`capabilities/widget.json`): `widget_fit`, `widget_layout` (edit mode and the lock), `widget_lock` and `widget_drag`. The hub may call none.
- **Layout** (`layout.rs`; core keeps it, `apps/core/src/layout/`):
  - A widget's place is saved per setup (the set of monitors connected), in logical pixels from the top-left of a monitor's work area. Docked and undocked each keep their own arrangement, and a place survives scale changes.
  - Monitors are keyed by a hash of their device path, read from Win32 (`win/monitors.rs`), so a key survives replugging and restarts.
  - **Which place applies:**
    - The current setup's place, or v0.1's (imported at cutover), whichever is newer.
    - Otherwise, the newest place from another setup that's on a monitor connected now.
    - Otherwise, the next spot down the dock (below).
  - Wherever a widget goes, it's pulled fully onto its monitor's work area. When monitors, resolutions or the taskbar change, every widget is placed again.
  - **The dock** (#294) is core's setting, set on the hub's Widgets page: a monitor (or the primary), an edge (left or right, by default right) and a gap between widgets (by default 0). It lives in core's `settings` table (owner `layout`, key `dock`), not in a place, so a new monitor setup uses it too. The shell reads it with the layout when core comes up.
  - **Reports:** the shell tells core the monitors (each one's hashed key, primary flag, work area in logical pixels and scale, nothing else) when core comes up and after a display change, and each widget's fitted size when it changes. A report never moves a window, and a failed one is logged and changes nothing.
  - **Tidy widgets** (the tray): core stacks every fitted widget down the dock edge in cluster order (Home, Body, Mind & tools), then the last tidy's order, then by name, with a second column inward when the first is full; it saves each place for this setup and the shell moves the windows there. Locks are kept, and a widget core leaves out stays where it is. `cli layout tidy` does the same without the tray; a running shell shows that when it or core next starts.
  - **Dragging:**
    - A widget can be dragged when it's unlocked (its pin; widgets start locked) or while edit mode is on (the tray's "Arrange widgets").
    - The page asks with `widget_drag` and Windows runs the drag. The shell refuses while the widget is locked, unless edit mode is on.
    - When the drag ends (`WM_EXITSIZEMOVE`), the widget is pulled onto the monitor it was dropped on, and its place is saved.
- **Two layout modes** (core's setting, `cli layout mode windows|scene` or the hub's Widgets page; ADR-0030). A mode change restarts core, and `core_ready` opens the new mode's windows: no window kind is swapped live.
  - **`windows`** (the default): one window per widget, as below.
  - **`scene`** (`scene.rs`, #389): one scene window on the gate monitor (else the primary), at most one focus window, and the hub on the hub screen beside the gate (ADR-0031).
    - **The scene window** (label `scene`) covers its monitor's work area: transparent, a tool window pinned below everything like a widget, shown without activation, loading `scene.html` under a token with the single scope `scene`. A transparent pixel never passes a click through on these windows, so the shell gives it a window region (`win/region.rs`): the ring, each orb, each slot and the focus frame while open. Everything else on the desktop keeps its clicks.
    - **Geometry** is the shell's, as pure functions in `layout.rs` (`layout::scene`, the design page's sections 4 and 10): the gate at the bottom left at its idle size, the orbs around the entered ring, the slot rail along the top (a switcher when the slots don't fit), and the focus rect 40 px right of the orb zone, or above it with 24 px of clearance when the work area is too narrow. The page gets its rects from `scene_rects` and the `wb:scene` event.
    - **The focus window** is a widget window (`w-<plugin>`, `plugin:<id>`, the widget capability), owned by the scene window so Win32 keeps it above the scene. It opens inside the ring the way the in-gate hub does (the ring's inside at the cap, shaped to its circle, #436); a body measured wider than the ring's box moves once to the focus rect, capped to it, its region cleared. There is one at a time: another portal closes the open one first, and the same portal changes nothing.
    - **The in-gate hub** is the hub's page and an `admin` token in a window owned by the scene window, shaped to the ring's inside. It shows once its page has loaded (or after 300 ms) without taking the focus, and closes when the owner leaves (Escape, `hub_leave`, or a click elsewhere). The tray's "Open hub" closes it and opens the plain hub window.
    - **Commands:** the scene page may call `scene_rects`, `scene_ready`, `scene_focus` and `scene_enter` (`capabilities/scene.json`), each only from the window labelled `scene`. The hub may call `hub_leave` (`capabilities/hub.json`), which does nothing in the plain hub window. Their permissions are in `permissions/scene.toml`, not `build.rs`, so the build script stays the cached one that Application Control lets run.
    - **Lifetime:** Win+Shift+W hides and shows the scene's windows. A display change places them again after the settle delay. A core restart reopens the scene window with a new token and the focus view closed. A crashed renderer reloads it. While core is down the scene window shows the fallback page in the gate's rect.
    - **Falling back:** the shell opens the widgets instead for this run when the scene window can't be created, its page doesn't call `scene_ready` within 10 s twice in a row, or its renderer fails twice in a minute. The tray then says "Scene unavailable: showing widgets", and the saved mode stays as it was.
- **Hub window:** opened by a left-click on the tray, "Open hub", or launching the app again. It gets an admin token that's revoked when it closes.
- **WebView2:** every window shares one renderer process (`--renderer-process-limit=1`). If a renderer crashes, its windows reload; if the browser process goes, they're reopened. The profile lives in `<home>\webview2`.
- **Tray:** core's status, the layout mode (Arrange widgets and Tidy widgets are greyed in scene mode), Open hub, Show/hide widgets, Arrange widgets (edit mode), Tidy widgets, Start with Windows (only on the real data home), Restart core, Quit.
- **Hotkey:** Win+Shift+W shows or hides every widget (in scene mode, the scene's windows). If another app holds it, the shell logs that and the tray still works.
- **Command bar** (#504, `bar.rs`): its keys come from core's `hotkeys` setting, registered at each core start and when the hub saves new ones (`hotkeys_changed`); the shell reports each hotkey `ok` or `taken`. The `bar` window holds a token with only the `commands` scope, revoked when it closes; its capability grants nothing, and the page asks for room or to close through its title. Escape, the keys again or losing the focus closes it.

## Run it

Needs rustup and the VS Build Tools C++ workload. The Rust version is pinned in `src-tauri/rust-toolchain.toml`.

- **`pnpm desktop dev`** builds the UI (core from source serves `apps/ui/dist`) and runs the shell from source against core from source, on `.dev-home` with a file master key, dev plugins and the fake AI client (like `pnpm dev`).
- **`pnpm desktop dev --selftest <report.json>`** runs the self-test instead (below).
- **`pnpm desktop build`** bundles core with the UI, builds the release shell and puts a runnable copy in `apps/desktop/dist/`: `SilasPortals.exe`, `core\` (the UI inside it) and `node.exe`. `core\build.json` says which commit the folder holds (its `id`: the commit's first 10 characters, with `-dirty` after them for uncommitted changes; see `apps/core/README.md`, "Command line and bundle"), and reads the same in the installed folder. Set `SILAS_HOME` to a test home before running it, or it uses the real one.
- **Installing the staged build** is the owner's one line, `& "<stage>\install.cmd"` ([docs/install.md](../../docs/install.md)). The launcher runs core's `cli install` on the stage's own Node.
- **`SilasPortals.exe --quit`** asks the shell that runs on the same data home to quit, the way the tray's Quit does, and starts nothing itself: with no shell running it exits at once. The install command uses it.
- **`SilasPortals.exe --restart-core`** asks that shell to restart core, like the tray's "Restart core", and starts nothing itself either. The install command uses it for a build that differs only in core. `shell.json` beside the exe (written by `pnpm desktop build`, `scripts/lib/shell-stamp.ts`) says which shell it is and that it knows this argument. It hashes the shell's own files, not the UI, so a UI change is a core-only one.
- **`pnpm desktop check`** runs `cargo fmt --check`, clippy with warnings as errors, and the Rust tests. CI runs it on Windows when the shell changes.

Rust builds share one target folder across worktrees (`CARGO_TARGET_DIR`, default `%LOCALAPPDATA%\cargo-target\silas-portals`) and use at most 8 jobs (`src-tauri/.cargo/config.toml`). The release profile has no fat LTO: the PC hard-reset once at the end of such a link during the spike (ADR-0010).

## Environment

The shell reads these, and passes its whole environment on to core (`apps/core/src/config.ts`).

| Variable                | Default                                   | What                                                                 |
| ----------------------- | ----------------------------------------- | -------------------------------------------------------------------- |
| `SILAS_HOME`            | `%LOCALAPPDATA%\SilasPortals`             | The data home, shared with core. The shell logs to `logs\shell.log`. |
| `SILAS_NODE`            | `node.exe` next to the exe, else the PATH | The Node that runs core                                              |
| `SILAS_CORE`            | `core\core.mjs` next to the exe           | Core's entry: the bundle, or `apps/core/src/main.ts` in a checkout   |
| `SILAS_SHARED_RENDERER` | on                                        | `0` gives each window its own renderer process                       |

A shell on any home other than the real one has its own app identifier, so it doesn't count as a second launch of the real app.

## Checks

- **Self-test:** `--selftest <report.json>` waits for the widgets, then checks from Win32 that they stay tool windows at the bottom of the z-order, out of Alt+Tab, through hide/show, activation, being raised (also while another app has the focus) and a caller setting `WS_EX_APPWINDOW`. It also checks that the user's app keeps the focus, and that core comes back within 5 s after being killed with every widget in its place. Then it swaps core as a core-only install does: core must stay down while held, the widgets must stay on screen, and core must be back within 5 s of the hold going, every widget in its place (`coreSwapOk`). While core is held there, a widget that reloads and the hub opened then must show the fallback page, and both must have core's pages again once it's back. Every widget's page must have come from core (`servedFromCore`), and a widget on the fallback page while core is up must get its page back by the fallback's own retry (`fallbackOk`). One widget is dropped on another monitor first, by code, so its saved place is part of the crash check. After the crash, once the widgets stop refitting, every widget is tidied as the tray does it: no two may overlap and each must be inside a monitor's work area (`placesTidy`), and the core swap then expects those tidied places back (`placesTidyKept`). Then it writes the report and quits, with exit code 1 if anything failed. In scene mode it runs the scene's stages instead: `sceneOk`, `sceneKept`, `rendererKilled`, `scenePageRefused`, `hubScreen`, `sceneFallback` and, last, `windowsFallback` ([the checklist](../../docs/testing/desktop-checklist.md)). `pnpm desktop dev --portals <n> --selftest <report.json>` adds n synthetic stand-in portals for core (`SILAS_SYNTHETIC_PORTALS`, #395; refused on the real data home). `pnpm desktop dev --selftest <report.json>` runs it once in each mode, setting the mode on the dev home first. Rerun it after changing `win/subclass.rs`, `windows.rs` or `layout.rs`, and after Windows updates. It saves every widget's place, so run it on a dev or test home: the shell refuses `--selftest` on the real data home, however the path names it (#433).
- **Desktop checklist:** [docs/testing/desktop-checklist.md](../../docs/testing/desktop-checklist.md), including what only a person can check.
- **Memory:** `powershell -File apps\desktop\scripts\measure-tree.ps1` sums the running shell's process tree (core and WebView2 included), the way ADR-0010 measured it. With no `-RootPid` it also counts the installed app, so give a dev shell's pid.

## Layout

| Path                           | What                                                                                                                                                            |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src-tauri/src/main.rs`        | Entry: config, plugins (single-instance, autostart, global shortcut), setup, run loop                                                                           |
| `src-tauri/src/config.rs`      | The data home, node and core paths, switches                                                                                                                    |
| `src-tauri/src/legacy_home.rs` | Adopts a data home from before ADR-0018 once: moves the old default folder and carries "Start with Windows" over                                                |
| `src-tauri/src/core_proc.rs`   | Starting, supervising and stopping core                                                                                                                         |
| `src-tauri/src/ui.rs`          | The app's own protocol: pages from core, or the fallback page                                                                                                   |
| `src-tauri/fallback/`          | The fallback page, the only page in the exe                                                                                                                     |
| `src-tauri/src/core_api.rs`    | Loopback HTTP to core: health, plugins, window tokens, layout, the UI's signed files                                                                            |
| `src-tauri/src/windows.rs`     | Widget and hub windows: tokens, fitting (grows away from the dock, raised above the other widgets), placing, dragging, edit mode, show/hide, renderer crashes   |
| `src-tauri/src/scene.rs`       | The scene's windows (ADR-0030): the scene window, the focus window, the in-gate hub, their commands and the fall back                                           |
| `src-tauri/src/layout.rs`      | Where widgets go: setups, which saved place applies, pulling widgets on-screen                                                                                  |
| `src-tauri/src/tray.rs`        | The tray icon and menu                                                                                                                                          |
| `src-tauri/src/shortcuts.rs`   | The global hotkey                                                                                                                                               |
| `src-tauri/src/selftest.rs`    | `--selftest`                                                                                                                                                    |
| `src-tauri/src/log.rs`         | `shell.log`                                                                                                                                                     |
| `src-tauri/src/win/`           | Win32: the subclass (and drag-end and display-change events), the monitors, the job object, focus, probes for the self-test, random tokens and nonces, the HMAC |
| `src-tauri/permissions/`       | The scene's and the hub's command permissions (`scene.toml`)                                                                                                    |
| `src-tauri/capabilities/`      | What each window type may call in the shell                                                                                                                     |
| `src-tauri/icons/icon.ico`     | The Silas Portals mark, 16 to 256 px; its sources are the SVGs beside it (`icons/README.md`)                                                                    |
| `scripts/measure-tree.ps1`     | Memory of a process tree                                                                                                                                        |
