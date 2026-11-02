# 0001. Tauri 2 shell + TypeScript core service + web widgets

- Status: Accepted
- Date: 2026-11-01
- Deciders: Benny

## Context

v0.1 consists of:

- 8 desktop widgets, each its own `powershell.exe` running WPF built in code. Each uses about 165–230 MB, and with the hub the whole thing measured about 1.7 GB.
- A Node hub (Telegram bot, supervisor, AI gateway, panel).
- A C# WinForms tray with a WebView2 hub window.
- VBS launchers.

It works, but:

- it can't be installed by anyone else, updated or sandboxed;
- each widget repeats 20–25% boilerplate;
- AI-written PowerShell UIs are fragile.

The goal is a product that can grow and possibly be sold: an installer, auto-update, other people's accounts, and widgets created from a prompt. Most code is written by Claude, so mainstream, well-typed technology matters.

## Decision

- **Shell:** `apps/desktop`, Tauri 2 in Rust, kept thin. It owns:
  - the tray, the global hotkey, autostart and single-instance;
  - the widget and hub windows (WebView2);
  - starting and supervising the core process;
  - the few Win32 tweaks the windows need.
- **Core:** `apps/core`, a headless TypeScript service on Node 26 LTS. It owns all behaviour: HTTP/WS API, plugins, AI, Telegram, integrations, storage, secrets. It never depends on the shell, so the same code can later run as a hosted backend.
- **UI:** `apps/ui`, a single React + Vite app. It renders the hub window (`hub.html`) and every widget window (`widget.html#/<plugin>`). Widget UIs only talk to core over HTTP/WS.

## Consequences

**Easier**

- One language, TypeScript, for nearly all code.
- A small installer: the WebView2 runtime ships with Windows 11.
- All widget windows share one WebView2 browser process.
- Per-window capability files make sandboxing possible.
- Widgets are plain web components, which suits AI-generated widgets.
- macOS becomes possible later.

**Harder**

- Building the shell needs rustup and the VS Build Tools C++ workload.
- Known Tauri/tao gaps on Windows:
  - `skip_taskbar` does not hide a window from Alt+Tab or Task View;
  - `always_on_bottom` is unreliable;
  - tao rewrites a window's extended styles whenever its flags change.

  So a Win32 subclass (`src-tauri/src/win/subclass.rs`) re-applies `WS_EX_TOOLWINDOW` on `WM_STYLECHANGING` and forces `HWND_BOTTOM` on `WM_WINDOWPOSCHANGING`. This is isolated in one module.

- Core is spawned as a plain child process inside a Job Object (`KILL_ON_JOB_CLOSE`), with a stdin lifeline. Tauri's sidecar API does not manage long-running children or clean up after a killed shell.
- Shipping node.exe adds about 80 MB uncompressed.

**Watch:** WebView2 memory. The M2 spike measures 9 windows, and the go/no-go is 600 MB or less (ADR-0010).

## Alternatives considered

- **Electron + TypeScript:** everything in one runtime with the simplest packaging, but a bigger install (~100 MB) and more RAM per widget window, which matters for an always-on widget product.
- **.NET (WPF/WinUI) host with WebView2:** builds on the existing tray, but Windows-only, and transparent WebView2 windows are awkward there.
- **Keep PowerShell/WPF:** no path to an installer, a sandbox or reliable AI-written widgets.
