# apps/desktop: the desktop shell

WidgetButler's Windows app: a thin Tauri 2 shell (ADR-0001, ADR-0010). It owns the tray, the hotkey, autostart, single-instance, the windows and core's lifetime, and nothing else. Everything the widgets show and do comes from core (`apps/core`), and the windows are the UI app (`apps/ui`).

## What it does

- **Core:** starts `node core.mjs` with the data home, a fresh admin token and a stdin lifeline, in a Job Object that kills core however the shell ends. If core exits, it's restarted after 0.5 s, then longer while it keeps failing (up to 30 s), and every window is reopened against the new core.
- **Widget windows:** one per plugin with a widget (`GET /v1/plugins`), loading `widget.html#/<plugin>`.
  - Each window gets its own token from core, `plugin:<id>`, which lives in core's memory only. An init script injects it as `window.__WB__`.
  - The Win32 subclass (`win/subclass.rs`) keeps them out of the taskbar, Alt+Tab and Task View and below every other window. They're shown with `SW_SHOWNOACTIVATE`, never Tauri's `show()`, which takes the user's focus.
  - Each is sized to its widget: the page reports its size with the `widget_fit` command (`apps/ui/src/shell.ts`). Only widget windows may call it (`capabilities/widget.json`).
  - New widgets stack down the right edge of the primary monitor's work area; saved layouts are M2.5. A widget keeps its place when core restarts.
- **Hub window:** opened by a left-click on the tray, "Open hub", or launching the app again. It gets an admin token that's revoked when it closes.
- **WebView2:** every window shares one renderer process (`--renderer-process-limit=1`). If a renderer crashes, its windows reload; if the browser process goes, they're reopened. The profile lives in `<home>\webview2`.
- **Tray:** core's status, Open hub, Show/hide widgets, Start with Windows (only on the real data home), Quit.
- **Hotkey:** Ctrl+Alt+Shift+W shows or hides every widget (v0.1 holds Win+Shift+W until M8).

## Run it

Needs rustup and the VS Build Tools C++ workload. The Rust version is pinned in `src-tauri/rust-toolchain.toml`.

- **`pnpm desktop dev`** builds the UI and runs the shell from source against core from source, on `.dev-home` with a file master key, dev plugins and the fake AI client (like `pnpm dev`).
- **`pnpm desktop dev --selftest <report.json>`** runs the self-test instead (below).
- **`pnpm desktop build`** bundles core and the UI, builds the release shell and puts a runnable copy in `apps/desktop/dist/`: `WidgetButler.exe`, `core\` and `node.exe`. Set `WIDGETBUTLER_HOME` to a test home before running it, or it uses the real one.
- **`pnpm desktop check`** runs `cargo fmt --check`, clippy with warnings as errors, and the Rust tests. CI runs it on Windows when the shell changes.

Rust builds share one target folder across worktrees (`CARGO_TARGET_DIR`, default `%LOCALAPPDATA%\cargo-target\widgetbutler`) and use at most 8 jobs (`src-tauri/.cargo/config.toml`). The release profile has no fat LTO: the PC hard-reset once at the end of such a link during the spike (ADR-0010).

## Environment

The shell reads these, and passes its whole environment on to core (`apps/core/src/config.ts`).

| Variable                       | Default                                   | What                                                                 |
| ------------------------------ | ----------------------------------------- | -------------------------------------------------------------------- |
| `WIDGETBUTLER_HOME`            | `%LOCALAPPDATA%\WidgetButler`             | The data home, shared with core. The shell logs to `logs\shell.log`. |
| `WIDGETBUTLER_NODE`            | `node.exe` next to the exe, else the PATH | The Node that runs core                                              |
| `WIDGETBUTLER_CORE`            | `core\core.mjs` next to the exe           | Core's entry: the bundle, or `apps/core/src/main.ts` in a checkout   |
| `WIDGETBUTLER_SHARED_RENDERER` | on                                        | `0` gives each window its own renderer process                       |

A shell on any home other than the real one has its own app identifier, so it doesn't count as a second launch of the real app.

## Checks

- **Self-test:** `--selftest <report.json>` waits for the widgets, then checks from Win32 that they stay tool windows at the bottom of the z-order, out of Alt+Tab, through hide/show, activation, being raised (also while another app has the focus) and a caller setting `WS_EX_APPWINDOW`. It also checks that the user's app keeps the focus, and that core comes back within 5 s after being killed. Then it writes the report and quits, with exit code 1 if anything failed. Rerun it after changing `win/subclass.rs` or `windows.rs`, and after Windows updates.
- **Desktop checklist:** [docs/testing/desktop-checklist.md](../../docs/testing/desktop-checklist.md), including what only a person can check.
- **Memory:** `powershell -File apps\desktop\scripts\measure-tree.ps1` sums the running shell's process tree (core and WebView2 included), the way ADR-0010 measured it.

## Layout

| Path                         | What                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------- |
| `src-tauri/src/main.rs`      | Entry: config, plugins (single-instance, autostart, global shortcut), setup, run loop |
| `src-tauri/src/config.rs`    | The data home, node and core paths, switches                                          |
| `src-tauri/src/core_proc.rs` | Starting, supervising and stopping core                                               |
| `src-tauri/src/core_api.rs`  | Loopback HTTP to core: health, plugins, window tokens                                 |
| `src-tauri/src/windows.rs`   | Widget and hub windows: tokens, fitting, placement, show/hide, renderer crashes       |
| `src-tauri/src/tray.rs`      | The tray icon and menu                                                                |
| `src-tauri/src/shortcuts.rs` | The global hotkey                                                                     |
| `src-tauri/src/selftest.rs`  | `--selftest`                                                                          |
| `src-tauri/src/log.rs`       | `shell.log`                                                                           |
| `src-tauri/src/win/`         | Win32: the subclass, the job object, focus, probes for the self-test, random tokens   |
| `src-tauri/capabilities/`    | What each window type may call in the shell                                           |
| `src-tauri/icons/icon.ico`   | A generated placeholder, until the M9 design work                                     |
| `scripts/measure-tree.ps1`   | Memory of a process tree                                                              |
