# Desktop checklist

What to check on the desktop shell (`apps/desktop`) before a release, after changing its window or layout code (`windows.rs`, `layout.rs`, `win/`), and after a Windows or WebView2 update. Most of it is automated by the self-test; the rest needs a person at the desktop.

Run everything on a test data home, never the real one. For example, in PowerShell, after `pnpm desktop build`:

```powershell
$env:SILAS_HOME = "$env:TEMP\silas-check-home"; $env:SILAS_KEY_PROVIDER = 'file'; $env:SILAS_AI_CLIENT = 'fake'
apps\desktop\dist\SilasPortals.exe --selftest "$env:TEMP\silas-selftest.json"   # the self-test; exit code 0 = pass
apps\desktop\dist\SilasPortals.exe                                              # for the checks by hand
```

`pnpm desktop dev` (and `pnpm desktop dev --selftest <report.json>`) does the same from source on `.dev-home`.

## The self-test

`--selftest` checks these from Win32 and writes them to its report (`pass`, then each stage):

| Check                                                                                                                                                                                                                         | Report field                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Widgets are tool windows, not app windows, and not in Alt+Tab or Task View: at start, after hide/show, activation, raising, `WS_EX_APPWINDOW`                                                                                 | `allToolWindows`, `noneInAltTab` in every stage        |
| Widgets stay below every other window, also when raised while another app has the focus                                                                                                                                       | `allAtBottom` in every stage                           |
| Showing widgets doesn't take the focus from the user's app                                                                                                                                                                    | `userAppKeptFocus`                                     |
| A killed core is back within 5 s, with every widget reopened                                                                                                                                                                  | `restartOk`, `msToCoreBack`, `msToWidgetsBack`         |
| A widget dropped on another monitor (by code, as a drag ends) is saved there, and every widget is back in its place after core's restart                                                                                      | `placesKept`, `placesBefore`, `placesAfter`            |
| Tidy widgets (#294), as the tray does it, once widgets stop refitting: no two overlap (1 px allowed for rounding), each is inside a work area, and the core swap brings the tidied places back                                | `placesTidy`, `placesTidyKept`, `tidy` in its stage    |
| A widget nearest the bottom grows past it through the shell's fit (#295): it is pulled inside its work area, keeps the edge facing the dock, goes above the other widgets but below other apps, and goes back to its place    | `compactFit`, `compactFit` in its stage                |
| A core swap as a core-only install does it (#198): core stops when asked and stays down while `core.hold` is there, the widgets stay on screen, and once the hold goes core is back within 5 s with every widget in its place | `coreSwapOk`, `coreSwap` in its stage                  |
| Every widget's page came from core, through the shell's protocol (#204)                                                                                                                                                       | `servedFromCore`                                       |
| While core is held, a widget that reloads and the hub opened then show the fallback page; with core back, both have core's pages again                                                                                        | `fallbackWhileDown`, `pagesBackWithCore` in `coreSwap` |
| Scene mode: every scene window is a tool window below other apps and out of Alt+Tab (at start, with a focus view, after hide/show, activation, raising); the user's app keeps the focus; the region is set                    | `sceneOk` (`windowsOk`)                                |
| Scene mode: the focus view is owned by the scene and above it, at the focus rect; the same portal again changes nothing and an unknown one is refused; no two scene rects overlap and each is inside its work area            | `sceneOk` (`focusView`, `rects`)                       |
| Scene mode: two focus requests in a row leave one focus window, inside the focus rect, clear of the slots, above the scene and below the user's app; Enter's view takes the keyboard and its close gives it back              | `sceneOk` (`focusOne`)                                 |
| Scene mode only, with two monitors: the gate monitor unplugged by code sends the scene whole to the primary, and replugged brings it back                                                                                     | `sceneOk` (`monitorUnplugged`)                         |
| Scene mode: a killed core comes back with a new scene window (a new token), the focus view closed, the same checks passing                                                                                                    | `sceneKept`                                            |
| Scene mode (#393): the entered gate is at most entryScale (at most 1.5) times idle, inside the work area; the in-gate hub is inside it with its region, and closes on leaving; the tray's Open hub is the plain hub           | `entryCap`                                             |
| Scene mode: while core is held, the scene window shows the fallback page in the gate's rect with no region and the gate opens no hub; with core back, its page again and the in-gate hub follows                              | `sceneFallback`, `coreSwap`                            |
| With core up but its answers held back, a reloaded widget shows the fallback page, which brings its page back by itself, with no restart                                                                                      | `fallbackOk`, `fallback` in its stage                  |

## By hand

1. **Alt+Tab, Win+Tab and the taskbar** show no widget. The hub, when open, is in all three like any app.
2. **Click a widget:** it reacts, and stays below the windows around it.
3. **Hotkey:** Win+Shift+W hides every widget, and again shows them, without taking the focus.
4. **Tray:** a left-click opens the hub; the menu shows "Core: running", and Open hub, Show/hide widgets and Quit work. Quit closes everything, and `shell.log` says core exited with code 0.
5. **Second launch:** starting the exe again opens the hub (or brings it forward) with the focus, and the second process exits.
6. **Killed shell:** end `SilasPortals.exe` in Task Manager. Its `node.exe` (core) and `msedgewebview2.exe` processes are gone within a second.
7. **Crashed renderer:** end the `msedgewebview2.exe` renderer processes (`--type=renderer` on the command line). Every window reloads, and `shell.log` says so.
8. **Size and DPI:** each widget shows all of its content, with no scrollbars, and its text is sharp, on every monitor (drag one across to check).
9. **Start with Windows** (on the real data home only): the tray's switch adds and removes `Silas Portals` under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`.
10. **Memory:** `powershell -File apps\desktop\scripts\measure-tree.ps1` with the shell running. ADR-0010 has the numbers to compare against.
11. **Lock and drag:**
    - A widget starts locked: its pin is dark, and dragging its header does nothing.
    - Click the pin: it turns gold, and the header drags the widget, also onto another monitor (where it rescales).
    - Drop it partly off the screen: it slides fully back on.
    - After Quit and a fresh start, it's where it was dropped.
12. **Arrange widgets** (the tray): every widget gets a gold dashed outline and drags from anywhere, locked or not, and its buttons don't react. Untick it: outlines go, and locked widgets stop moving.
13. **Monitors:** unplug a monitor with a widget on it.
    - The widget comes over to a monitor that's left, whole.
    - Arrange a little, then plug the monitor back in: the widgets go back to where they were with both monitors.
    - Moving the taskbar, or changing a resolution, keeps every widget on-screen.
14. **Tidy widgets** (the tray): every widget goes into one column down the dock edge (the hub's Widgets page sets the monitor, edge and gap; by default the primary's right edge), Home first, then Body, then Mind & tools, with a second column inward if the first is full. No two overlap, and each widget's lock is as it was. After Quit and a fresh start, they're where the tidy put them.
15. **Compact widgets:** hover a compact widget: it grows under the same header and folds back when the mouse leaves.
16. **Overlap on hover** (after a tidy): hover the lowest widget in the column. It grows away from the dock edge, stays fully on-screen and is drawn over the widgets it overlaps, never over another app's window, and nothing takes the focus. Move the mouse off: it goes back to its tidied place.

### Scene mode by hand (ADR-0030)

Set it on the test home with `cli layout mode scene` before starting the shell (`windows` puts the widgets back).

1. **Hotkey:** Win+Shift+W hides the scene, the focus view and the in-gate hub, and shows them again, without taking the focus. The self-test checks this through the command only, since the installed app holds the keys.
2. **Alt+Tab, Win+Tab and the taskbar** show no scene window, focus view or in-gate hub.
3. **Clicks:** a click on an orb opens its focus view beside the gate (above it on a portrait monitor). A click on the desktop next to the gate, between the slots or under the focus view's frame reaches the desktop. Escape closes the focus view, and in the gate leaves it.
   **The focus view (#392):** it shows the body expanded with a close control and no pin; its buttons work as in the widget. Escape, the close control, the orb again or another orb closes it, and no two are ever open. Tab to an orb and press Enter: the view takes the keyboard on its heading, and Escape puts it back on that orb. With `cli layout scene set focus '{"open":"hover"}'`, resting on an orb opens it and leaving both the orb and the view closes it after about 0.6 s; at `click` it stays.
4. **The gate (#393):** a click on "Open the hub" swells the gate (not under reduced motion) and opens the hub inside it, headed "Overlord Watchtower", one column that scrolls, with no taskbar button and no seam; the orbs and slots stay put. Every page works there and a Settings field saves. Escape, the close control or the gate's control again leaves; a click elsewhere leaves too. Tab to "Open the hub" and press Enter: the keyboard lands on the hub's navigation, and Escape puts it back on that control. The tray's "Open hub" and a second launch open the plain hub; `cli layout mode windows` brings the widgets back on the next start.
5. **Monitors:** with the gate on a second monitor (the hub's Widgets page), unplug it: the scene comes to the primary whole. Plug it back in: the scene returns.
6. **Scaling:** at 100%, 125% and 150%, and with the taskbar on each side, the gate, the orbs, the slots and the focus view are all on-screen, and none overlaps another.
7. **Tray:** it says "Mode: scene", and Arrange widgets and Tidy widgets are greyed.

## Results

### 2026-11-03, M2.7 (the installed release build on the real data home; monitors 2560×1440 at 100% and 2160×3840 at 150%)

- **By hand:**
  - 9 (Start with Windows): ticking the tray's switch added the app's value under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, pointing at the installed exe. Unticking it, and a reboot to see the shell come back on its own, are left for Benny: he chose not to reboot that day.
  - 6 (killed shell), again: core and every WebView2 process of the shell were gone within 2 s, and the shell started again through Explorer with core ready in 209 ms.
  - v0.1 import at usage's cutover: after `cli layout import-legacy usage` and a shell restart, the usage window was at 2156, 2 on the primary monitor, 402×567, where v0.1's had been.
- **Watch out:** both tray icons had the product's name until M8. The new shell's menu starts with "Core: running" and ends with "Quit" and that name; v0.1's ends with "Exit tray".

### 2026-11-03, M2.5 (from source; monitors 2560×1440 at 100% and 2160×3840 at 150%)

- **Self-test:** passed from source and 2 of 2 on the release build, each with 2 widgets.
  - The usage widget was dropped on the 150% monitor at 3100, 942, and was there again after core's restart. The example widget kept its default spot.
  - On the release build, core was back 0.75 s after being killed, and the widgets 1.26–1.28 s after.
- **By hand** (drags with SendInput, on a test home):
  - 11 (lock and drag):
    - With usage unlocked, a drag by its header moved it onto the 150% monitor. It rescaled to 603×851 (402×567 at 1.5×) and was saved as 300, 498 logical pixels there.
    - After a core restart it reopened at the same physical spot, whole and sharp.
    - Clicking the pin locked it (saved), and a drag then did nothing.
    - Unlocked again, a drop past the right edge slid it back to 4117, flush with the edge.
  - 13, in part: with both widgets moved away by code and a display change sent to them, both went back to their places within a second. Unplugging and replugging a monitor is left for Benny.
  - v0.1 import: `cli layout import-legacy usage` brought over v0.1's place (2156, 2, where v0.1's usage window really is), and a second run changed nothing. After a core restart the widget was there, at 100%.
  - 12 (Arrange widgets) is left for Benny: it's a tray switch, and its effect on the page is covered by the UI tests.
- **Tests:** layout rules (which place applies, v0.1 conversion, pulling on-screen, drops across monitors) in `layout.rs`; core's store, routes and importer in `apps/core/test/layout.test.ts`; the frame's pin, drag and edit mode in `packages/ui`; the page's side in `apps/ui/src/shell.test.ts`.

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
