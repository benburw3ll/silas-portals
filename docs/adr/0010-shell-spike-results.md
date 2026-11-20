# 0010. Shell spike results: Tauri 2 widget windows on Windows

- Status: Accepted; narrowed by [0030](0030-the-desktop-scene.md): one window per widget is the `windows` layout mode, and the `scene` mode has its own windows; since 2026-11-19 `windows` mode is removed and this record no longer describes an owner-facing mode, by [0039](0039-the-console-is-the-only-desktop.md)
- Date: 2026-11-02 (accepted 2026-11-03)
- Deciders: Benny, drafted by Claude

## Context

ADR-0001 chose a Tauri 2 shell, with each widget in its own WebView2 window. It left one thing to measure: WebView2's memory. The go/no-go was **600 MB or less for 9 windows**. The M2.0 spike also had to show that a widget window can behave like a desktop widget:

- it stays out of Alt+Tab, Task View and the taskbar;
- it stays below every other window;
- it scales correctly per monitor;
- it hides and shows cleanly.

**What was built:** the branch `spike/m2-0-tauri-windows` (`spikes/tauri-windows/`). It is kept for reference and never merged.

- Tauri 2.12.5 opens N transparent, undecorated windows. Each loads the real built `widget.html#/usage` and gets `window.__WB__` from an init script, as the shell will.
- The widgets talk to a bundled core, which has a temporary data home and reads the real v0.1 files, so the usage widget showed live data.
- A Win32 subclass (`win.rs`) handles the window behaviour.
- A self-test checks styles, Alt+Tab eligibility, the z-order and DPI from Win32.
- A script sums each process tree's memory. The same script measured v0.1 for comparison.

**Machine:**

- Ryzen 7 7700X, 32 GB of RAM, RTX 5060 Ti, Windows 11 build 26300, WebView2 156.
- Two monitors: 2560×1440 at 100%, and 2160×3840 (portrait) at 150%.

### Memory

Memory was measured 15 s after the pages loaded. All numbers are in MB, as sums over the shell and its WebView2 processes.

| Configuration                                                                     | Processes      | Working set | Private working set | Private bytes |
| --------------------------------------------------------------------------------- | -------------- | ----------- | ------------------- | ------------- |
| 3 widget windows                                                                  | 1 + 8 WebView2 | 543         | 169                 | 271           |
| 9 widget windows                                                                  | 1 + 14         | 1,039       | 372                 | 570           |
| 9 widget windows, hidden                                                          | 1 + 14         | 1,029       | 340                 | 533           |
| 9 widget windows, `--renderer-process-limit=1`                                    | 1 + 10         | 770         | 311                 | 456           |
| Core (Node, all plugins)                                                          | 1              | 81–84       | 38–40               | 77–79         |
| **v0.1, all of it** (8 PowerShell widgets, hub, Ring server, tray + its WebView2) | 21–27          | 1,715–1,751 | 458–819             | 1,621–1,788   |

- **Two runs:** the 9-window figures come from the second of two full runs. The first, from a build with fat LTO, was within 4% of them.
- **The three metrics:**
  - The working set is what the 1.7 GB baseline in ADR-0001 used.
  - The private working set is what Task Manager's "Memory" column shows.
  - Private bytes is committed memory that belongs to the process alone.
- **Fixed cost:** WebView2 always runs 5 support processes (browser, GPU, network, storage, crash reporter), plus the shell. Together they cost about 295 MB of working set, 68 MB of private working set and 122 MB of private bytes, whatever the number of windows.
- **Per window:** each window costs about 83 MB of working set, 34 MB of private working set and 50 MB of private bytes, because each window gets its own renderer process.
- **Hiding windows** frees almost nothing.
- **The renderer limit:** with `--renderer-process-limit=1`, Chromium used 5 renderer processes for the 9 windows instead of 9, and saved about a quarter of the working set.

**Against the bar:** the bar didn't name a metric.

- **Baseline's metric:** read with the metric the 1.7 GB baseline used (summed working set), 9 windows measure **1,039 MB, or 770 MB with the renderer limit. That does not meet 600 MB.**
- **Private metrics:** on both private metrics, 9 windows come in under 600 MB (311–372 and 456–570).
- **Why the working-set sum overstates:** it counts the shared WebView2 code once per process. v0.1's sum has the same bias, from .NET and WPF shared by its 8 PowerShell processes.
- **Against v0.1:** on every metric, the new platform (9 widgets plus core) uses less than v0.1:
  - 36% less working set, or 51% less with the renderer limit;
  - 60% less private bytes;
  - a private working set inside v0.1's range, which swings with Windows trimming the WPF processes.

### Window behaviour

The self-test ran 19 times with the subclass and twice without, with 3 or 9 windows across both monitors.

| Check                                                                                                         | With the subclass                                                                                                                                                                                                   | Tauri's flags alone (`skip_taskbar`, `always_on_bottom`) |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Out of Alt+Tab, Task View and the taskbar, after 5 hide/show cycles and after a caller sets `WS_EX_APPWINDOW` | Pass, every run                                                                                                                                                                                                     | **Fail**: every window was eligible for Alt+Tab          |
| Stays below other windows after being activated, and after being raised while it has the focus                | Pass in every run where the widget kept the focus                                                                                                                                                                   | Pass                                                     |
| Stays below other windows after being raised while another app has the focus                                  | Pass 3 of 3 with the after-the-fact step (Decision, item 1). Without it: **fail 3 of 3** in this test (it went above Claude and Chrome), and twice more in earlier runs where a click moved the focus away mid-test | Not run                                                  |

**Other findings:**

- **Focus:** Tauri's `show()` activates the window, so showing a widget took the keyboard focus from the app the user was in. With `ShowWindow(SW_SHOWNOACTIVATE)`, the user's app kept the focus in every run.
- **DPI:** a 340×230 logical window became 510×345 physical at 150% (144 DPI) and stayed at 340×230 at 100%. The text was sharp on both monitors.
- **Speed:** from process start, 3 pages loaded in 0.35–0.47 s and 9 in 0.66–0.88 s. Showing all 9 windows took under 1.5 ms.
- **Killing the shell:** its WebView2 processes exited with it, and none were left behind.
- **Hand check:** the owner looked at 9 live widgets on both monitors and reported them fine overall, with one exception. The spike's fixed 340×230 window was too small for the usage widget, which showed scrollbars.
- **Not covered:**
  - memory over hours (leaks);
  - sleep and resume;
  - plugging and unplugging monitors (M2.5);
  - surviving Win+D (deferred);
  - WebView2 updates.

## Decision

**Go with Tauri 2** for the shell (M2.4). The owner accepted the memory result: 9 windows come in under 600 MB on both private metrics and below v0.1 on every metric, but not on summed working set. The shell must meet these requirements.

1. **Win32 subclass on every widget window**, as the spike's `win.rs` has it. It does three things:
   - on `WM_STYLECHANGING` for the extended style, it adds `WS_EX_TOOLWINDOW` and removes `WS_EX_APPWINDOW`;
   - on `WM_WINDOWPOSCHANGING`, it sets `HWND_BOTTOM` and clears `SWP_NOZORDER`;
   - on `WM_WINDOWPOSCHANGED` and `WM_ACTIVATE`, it posts itself a message that moves the window back to `HWND_BOTTOM` with `SWP_NOACTIVATE`, guarded so that move doesn't post another.
2. **Never Tauri's `show()` for widgets:** use `ShowWindow(SW_SHOWNOACTIVATE)`.
3. **Each window is sized to its widget**, and a widget page never scrolls.
4. **`--renderer-process-limit=1`** for the WebView2 environment, keeping Tauri's default switches. It comes with:
   - a handler that reloads the windows if the renderer process fails;
   - a setting that turns it off, in case one widget's scripts ever slow the others.
5. **The spike's measuring script carries into M2.4**, and the M2 demo measures the real shell against v0.1 again.

## Consequences

- **Cost per widget:** each extra widget costs about 34 MB of private working set (83 MB of working set). Widget count is the main lever on memory, so each new widget should earn its window.
- **Brittle points:**
  - The subclass relies on documented Win32 messages. Even so, a Windows update that changes z-order or activation paths could break it, so it stays isolated in one module, with the self-test kept as its check.
  - The renderer limit is a Chromium switch, not a WebView2 API. It is re-checked when WebView2 updates.
- **Memory bar:** from here on the 600 MB bar is read against the private metrics. Summed working set stays over it, so the M2 demo reports all three metrics against v0.1. If the bar ever has to hold on summed working set, see the alternatives below for what would meet it.
- **Build settings:** during the spike the PC hard-reset once, at the end of a release build's fat-LTO link, with no spike windows open. The logs show no bug check, no dump and no hardware error. After that, spike builds dropped fat LTO and the single codegen unit and ran 8 jobs. Five builds and about 20 runs followed with no further resets. The shell's release profile keeps those settings until there's a reason to change them.

## Alternatives considered

- **Tauri's flags without the subclass:** the windows show in Alt+Tab and Task View.
- **Several widgets in one window** (one per monitor): the fewest processes, but per-widget z-order, click-through on transparent areas and dragging between monitors all get hard. The renderer limit gets much of the saving anyway.
- **Electron:** the same Chromium cost per window, plus its own runtime. No saving.
- **Native UI per widget** (WinUI, or WPF as v0.1 has it): it could use less memory, but it throws away the web widgets, the design system and the single codebase for the hub and widgets. v0.1's WPF widgets used 165–230 MB of working set each.
- **No-go:** stay on v0.1's architecture, which costs more memory than this design and has none of the platform work.
