# Desktop checklist

What to check on the desktop shell (`apps/desktop`) before a release, after changing its window code (`windows.rs`, `win/`), and after a Windows or WebView2 update. Most of it is automated by the self-test; the rest needs a person at the desktop.

Run everything on a test data home, never the real one. For example, in PowerShell, after `pnpm desktop build`:

```powershell
$env:WIDGETBUTLER_HOME = "$env:TEMP\wb-check-home"; $env:WIDGETBUTLER_KEY_PROVIDER = 'file'; $env:WIDGETBUTLER_AI_CLIENT = 'fake'
apps\desktop\dist\WidgetButler.exe --selftest "$env:TEMP\wb-selftest.json"   # the self-test; exit code 0 = pass
apps\desktop\dist\WidgetButler.exe                                          # for the checks by hand
```

`pnpm desktop dev` (and `pnpm desktop dev --selftest <report.json>`) does the same from source on `.dev-home`.

## The self-test

`--selftest` checks these from Win32 and writes them to its report (`pass`, then each stage):

| Check                                                                                                                                         | Report field                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Widgets are tool windows, not app windows, and not in Alt+Tab or Task View: at start, after hide/show, activation, raising, `WS_EX_APPWINDOW` | `allToolWindows`, `noneInAltTab` in every stage |
| Widgets stay below every other window, also when raised while another app has the focus                                                       | `allAtBottom` in every stage                    |
| Showing widgets doesn't take the focus from the user's app                                                                                    | `userAppKeptFocus`                              |
| A killed core is back within 5 s, with every widget reopened                                                                                  | `restartOk`, `msToCoreBack`, `msToWidgetsBack`  |

## By hand

1. **Alt+Tab, Win+Tab and the taskbar** show no widget. The hub, when open, is in all three like any app.
2. **Click a widget:** it reacts, and stays below the windows around it.
3. **Hotkey:** Ctrl+Alt+Shift+W hides every widget, and again shows them, without taking the focus.
4. **Tray:** a left-click opens the hub; the menu shows "Core: running", and Open hub, Show/hide widgets and Quit work. Quit closes everything, and `shell.log` says core exited with code 0.
5. **Second launch:** starting the exe again opens the hub (or brings it forward) with the focus, and the second process exits.
6. **Killed shell:** end `WidgetButler.exe` in Task Manager. Its `node.exe` (core) and `msedgewebview2.exe` processes are gone within a second.
7. **Crashed renderer:** end the `msedgewebview2.exe` renderer processes (`--type=renderer` on the command line). Every window reloads, and `shell.log` says so.
8. **Size and DPI:** each widget shows all of its content, with no scrollbars, and its text is sharp. Repeat on a monitor with another scale once widgets can be dragged there (M2.5).
9. **Start with Windows** (on the real data home only): the tray's switch adds and removes `WidgetButler` under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`.
10. **Memory:** `powershell -File apps\desktop\scripts\measure-tree.ps1` with the shell running. ADR-0010 has the numbers to compare against.

## Results

### 2026-11-03, M2.4 (release build, Windows 11 build 26300, WebView2 156; monitors at 100% and 150%)

- **Self-test:** after the fix below, it passed 4 of 4 runs on the release build (3 with 1 widget, 1 with 2) and 1 of 1 from source (2 widgets).
  - On the release build, core was back 0.73–0.75 s after being killed, and the widgets 1.16–1.24 s after. From source: 1.04 s and 1.57 s.
  - The first release run failed: the widget couldn't reopen because its old window hadn't finished closing. That's fixed (the shell now waits for it), and the self-test caught it, as it should.
- **By hand:**
  - 3 (hotkey): passed, with the keys sent by SendInput.
  - 5 (second launch): passed; the hub opened with the focus and the second process exited with code 0.
  - 6 (killed shell): passed; core and all 8 WebView2 processes were gone within 1.5 s.
  - 7 (crashed renderer): passed; after all 3 renderers were ended, the 3 windows reloaded.
  - 8 (size): passed; the usage widget is 402×567 and the example 362×319, both whole with no scrollbars.
  - 1, 2, 4 and 9 are left for Benny's review.
- **Memory** (2 widgets plus core, 20 s after start): 490 MB working set, 156 MB private working set, 317 MB private bytes, in 9 processes.
