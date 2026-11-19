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

| Check                                                                                                                                                                                                                                 | Report field                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Widgets are tool windows, not app windows, and not in Alt+Tab or Task View: at start, after hide/show, activation, raising, `WS_EX_APPWINDOW`                                                                                         | `allToolWindows`, `noneInAltTab` in every stage        |
| Widgets stay below every other window, also when raised while another app has the focus                                                                                                                                               | `allAtBottom` in every stage                           |
| Showing widgets doesn't take the focus from the user's app                                                                                                                                                                            | `userAppKeptFocus`                                     |
| A killed core is back within 5 s, with every widget reopened                                                                                                                                                                          | `restartOk`, `msToCoreBack`, `msToWidgetsBack`         |
| A widget dropped on another monitor (by code, as a drag ends) is saved there, and every widget is back in its place after core's restart                                                                                              | `placesKept`, `placesBefore`, `placesAfter`            |
| Tidy widgets (#294), as the tray does it, once widgets stop refitting: no two overlap (1 px allowed for rounding), each is inside a work area, and the core swap brings the tidied places back                                        | `placesTidy`, `placesTidyKept`, `tidy` in its stage    |
| A widget nearest the bottom grows past it through the shell's fit (#295): it is pulled inside its work area, keeps the edge facing the dock, goes above the other widgets but below other apps, and goes back to its place            | `compactFit`, `compactFit` in its stage                |
| A core swap as a core-only install does it (#198): core stops when asked and stays down while `core.hold` is there, the widgets stay on screen, and once the hold goes core is back within 5 s with every widget in its place         | `coreSwapOk`, `coreSwap` in its stage                  |
| Every widget's page came from core, through the shell's protocol (#204)                                                                                                                                                               | `servedFromCore`                                       |
| While core is held, a widget that reloads and the hub opened then show the fallback page; with core back, both have core's pages again                                                                                                | `fallbackWhileDown`, `pagesBackWithCore` in `coreSwap` |
| Scene mode: every scene window is a tool window below other apps and out of Alt+Tab (at start, with a focus view, after hide/show, activation, raising); the user's app keeps the focus; the region is set                            | `sceneOk` (`windowsOk`)                                |
| Scene mode: the focus view is owned by the scene and above it, in the pane or on the stage; the same portal again changes nothing and an unknown one is refused; no two scene rects overlap and each is inside its work area          | `sceneOk` (`focusView`, `rects`)                       |
| Scene mode: two focus requests in a row leave one focus window, in the pane (or on the stage when wider), no region, clear of the tiles, above the scene, and below the user's app; Enter's view takes the keyboard and gives it back | `sceneOk` (`focusOne`)                                 |
| Scene mode (#695): a body wider than the pane goes to the stage; entering the hub closes an open body, opening a body leaves the hub, and the console opens no collection                                                             | `sceneOk` (`focusOne`: `widestToStage`, `hubOrBody`)   |
| Scene mode only, with two monitors: the gate monitor unplugged by code sends the scene whole to the primary, and replugged brings it back                                                                                             | `sceneOk` (`monitorUnplugged`)                         |
| Scene mode: a killed core comes back with a new scene window (a new token), the focus view closed, the same checks passing                                                                                                            | `sceneKept`                                            |
| Scene mode (ADR-0031): the scene's hub opens at the hub screen's rect, rectangular with no region, above the scene and below the owner's app, over no tile; closes on leaving; the tray's Open hub is the plain hub                   | `hubScreen`                                            |
| Scene mode: while core is held, the scene window shows the fallback page in the console panel's rect with no region and opens no hub; with core back, its page again and the scene's hub follows                                      | `sceneFallback`, `coreSwap`                            |
| With core up but its answers held back, a reloaded widget shows the fallback page, which brings its page back by itself, with no restart                                                                                              | `fallbackOk`, `fallback` in its stage                  |
| Scene mode (#395): the renderer ended as a crash ends it; the scene reloads core's page, stays the scene, and opens the hub                                                                                                           | `rendererKilled`                                       |
| Scene mode (#395): core's answers refused as a bad signature is; the fallback page shows, then core's page by its own retry, and the scene opens the hub                                                                              | `scenePageRefused`                                     |
| Scene mode (#395), last: the renderer failing twice within a minute falls back to `windows` mode, the scene closed and the widgets open                                                                                               | `windowsFallback`                                      |
| Scene mode: how many portals core listed and how long the portal order is (`--portals <n>` adds stand-ins); with none, the focus stages are skipped                                                                                   | `portals`, `belt`                                      |
| Scene mode (#695, ADR-0039): the console is placed whatever gate style the home has saved; its region open and closed, a body in its pane, the command bar refused without a click; bodies kept open beside it                        | `style`, `sceneOk` (`console`, `kept`)                 |

## By hand

1. **Alt+Tab, Win+Tab and the taskbar** show no widget. The hub, when open, is in all three like any app.
2. **Click a widget:** it reacts, and stays below the windows around it.
3. **Hotkey:** Win+Shift+W hides every widget, and again shows them, without taking the focus.
   - **Command bar** (#504): its keys (the Settings page) open a small bar with the focus, centred on the monitor under the pointer and out of Alt+Tab and the taskbar; typing lists commands and Enter runs one; Escape, the keys again or a click elsewhere closes it. When another app holds the keys, the Settings page says "Taken by another app".
   - **Finding box** (#505): its keys (Super+Shift+F unless changed on the Settings page) open a one-line box with the focus, centred on the gate monitor; Enter saves and closes it, Escape or the keys again close it. The Settings page's Findings card lists it with a thumbnail that shows only the Silas Portals windows (no other app, not the hub, not the box), and `cli findings export <folder>` writes it to a folder you name.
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
14. **Tidy widgets** (the tray): every widget goes into one column down the dock edge (the hub's Desktop page sets the monitor, edge and gap; by default the primary's right edge), Home first, then Body, then Mind & tools, with a second column inward if the first is full. No two overlap, and each widget's lock is as it was. After Quit and a fresh start, they're where the tidy put them.
15. **Compact widgets:** hover a compact widget: it grows under the same header and folds back when the mouse leaves.
16. **Overlap on hover** (after a tidy): hover the lowest widget in the column. It grows away from the dock edge, stays fully on-screen and is drawn over the widgets it overlaps, never over another app's window, and nothing takes the focus. Move the mouse off: it goes back to its tidied place.

### Scene mode by hand (ADR-0030; the console, ADR-0039)

Set it on the test home with `cli layout mode scene` before starting the shell (`windows` puts the widgets back). The scene is the console (#695), whatever gate style the home has saved.

1. **Hotkey:** Win+Shift+W hides the scene, the focus view, the kept bodies and the scene's hub, and shows them again, without taking the focus. The self-test checks this through the command only, since the installed app holds the keys.
2. **Alt+Tab, Win+Tab and the taskbar** show no scene window, focus view, kept body or scene hub.
3. **Closed:** the console starts closed: the strip alone, 24 px in from the bottom-left corner, with the slots as tiles in rows of three just above it. The desktop takes clicks everywhere but the tiles and the strip.
4. **A body:** a click on a portal opens the console and the portal's body in the pane, right of the rail, filling it; a tile's control does the same. The hub screen and the stage do not move. Another portal closes the open body first, and no two are ever open.
5. **Wide bodies and the page:** a body too wide for the pane opens on the stage. "Open the full page" moves the body to the hub screen, and back returns it to the pane.
6. **Closing:** the open/close control closes the body with the console, and no body window is left behind.
7. **The hub screen (ADR-0031):** the hub opens on the hub screen beside the console (above it on the portrait monitor), the plain hub's pages on an opaque plate, with no taskbar button. Every page works there, and a Settings field saves. Escape, the close control or a click elsewhere leaves. The tray's "Open hub" and a second launch open the plain hub; `cli layout mode windows` brings the widgets back on the next start.
8. **Command bar:** the strip's command bar control opens the bar, focused. A second click leaves it open, and the bar's keys still close it.
9. **Monitors:** with the gate monitor set to a second monitor (the hub's Desktop page), unplug it: the scene comes to the primary whole. Plug it back in: the scene returns.
10. **Scaling:** at 100%, 125% and 150%, and with the taskbar on each side, the strip, the tiles, the open body and the kept bodies are on-screen, and none overlaps another.
11. **Tray:** it says "Mode: scene", and Arrange widgets and Tidy widgets are greyed.

## The scene (#395)

The scene was validated against [the scene design](../design/desktop-scene.md)'s acceptance matrix (section 12) in 2026-11, on the look the console replaced (ADR-0039); that record is under Results. On the console the checks are the self-test's scene stages and the list above, on dev homes with the dev home's ten portals (the nine plus `example`) and with twenty: ten synthetic stand-ins (`example-02` to `example-11`) on top. A stand-in is a listing, not a plugin: it shows on the rail and in the tiles, and its glance views answer invented values. Its widget window, in `windows` mode, says there is no widget of that name. Core refuses the stand-ins on the real data home.

- **e2e:** `pnpm --filter @silas/ui e2e` runs the scene's cases, the slot case once with ten portals and once with twenty (`SILAS_SYNTHETIC_PORTALS` on its own core).
- **Self-test:** set `SILAS_HOME` to a new throwaway folder in that terminal first, since the CLI's default is the real data home. Start core once from source so the home has a database, then run `SILAS_SELFTEST_MODES=scene pnpm desktop dev --selftest <report.json>` (it sets scene mode itself): the report is `<report>.scene.json`, with `style: "console"`. Run it again on new homes with `--portals 10`, and with every portal switched off (`cli plugins disable <every id>`, with the same `SILAS_HOME`).
- **Numbers:** `pnpm desktop dev` in scene mode on a throwaway home (add `SILAS_SYNTHETIC_PORTALS=10` for twenty), idle. Memory comes from `measure-tree.ps1 -RootPid <dev shell pid>`, never the default name, which also matches the installed app. CPU and GPU come from the #386 spike's sampling script (`apps/desktop/scripts/spike-sample.ps1` on `origin/spike/scene-windows`, run from a copy) over an hour. The bar is ADR-0030's: under 372 MB of private working set (ADR-0010's nine widgets), with ten portals (the nine plus the example) and then twenty. CPU and GPU are held to #163's numbers: 60 ms of work a second across all windows (6% of one core) and 5% GPU.

### Recovery

Each case ends in a state of section 8, with a way into the hub.

| Case                       | Section 8 state                                  | Check                                                   |
| -------------------------- | ------------------------------------------------ | ------------------------------------------------------- |
| Core killed                | Shell or core restart: focus closed, scene back  | Self-test `sceneKept`                                   |
| The renderer killed        | Idle again; the console opens the hub            | Self-test `rendererKilled`                              |
| The scene page refused     | Core offline (the fallback page), then Idle      | Self-test `scenePageRefused` (`hubReachable`)           |
| The gate monitor unplugged | Idle on the primary, then back                   | Self-test `monitorUnplugged`                            |
| An empty home              | Empty home: boots healthy into the scene         | Each self-test run starts on a fresh home; by hand 13   |
| Every portal off           | Empty home: the console, no portals, hub reached | Self-test with every portal off (`belt` 0, `hubScreen`) |
| The renderer fails twice   | Scene unavailable: the widgets for this run      | Self-test `windowsFallback`                             |

### The owner's checklist (on the real machine, after the install)

On the real data home, after installing the staged build:

1. Two monitors: the console on the chosen one, sharp at 100% and at 150%.
2. The tiles: each shows the view you chose, and keeps it after a restart.
3. A body: a portal opens its body in the pane; a body kept open is back beside the console after a restart.
4. The hub: it opens on the hub screen beside the console; Escape leaves to the same console.
5. Alt+Tab and the taskbar show none of the scene.
6. Win+Shift+W hides and shows the whole scene.
7. A doorbell press changes only the doorbell's tile; a proposal waits in the hub's inbox.
8. Used the console for a few days.

## Results

### 2026-11-09, #395: the scene with ten and twenty portals (from source on main 50cb201 plus this PR, debug shell; monitors 2560×1440 at 100% and 2160×3840 at 150%)

- **Self-test, scene mode, fresh throwaway homes:** passed with ten portals (`portals` 10, `belt` 6), with twenty (`--portals 10`: 20, 6) and with every portal off (0, 0). Each run passed `sceneOk`, `sceneKept`, `rendererKilled`, `scenePageRefused`, `entryCap`, `sceneFallback` and `windowsFallback`. The renderer's page was back within 0.45 s of the kill starting (PowerShell's start included), and the refused page within 0.55 s of answers were trusted again.
- **e2e:** 15 of 15, the slot case with ten and with twenty portals.
- **Memory, idle in scene mode** (`measure-tree.ps1 -RootPid`, eight processes: the shell, core and six WebView2): ten portals 183.2 MB private working set (536 MB working set, 340 MB private bytes); twenty 175.5 MB (529 MB, 330 MB). Both are under the 372 MB bar. Twenty is not above ten, since the scene draws at most the belt's six orbs and three slots.
- **CPU and GPU, idle in scene mode, ten minutes (#394's box):** the shell's tree used 4.23% of one core (about 42 ms a second, under #163's 60) and 1.35% GPU (under 5%); core used 0.2%.
- **CPU and GPU, idle in scene mode, one hour:** the shell's tree used 3.01% of one core with ten portals (61 minutes) and 3.09% with twenty (76 minutes), about 30 ms a second, under #163's 60; core used 0.18% and 0.2%. GPU, sampled once a minute for an hour (04:03 to 05:03Z): 1.0% average and 2.6% peak with ten portals, 0.88% and 2.24% with twenty, under 5%. The shells were stopped at about 05:00, so the last three samples read 0 and the averages are about 5% low. The spike script's own GPU read failed on both hour runs (a counter instance came and went), so GPU came from a sampler that skips a failed read. After 75 minutes idle the private working set was 131.4 MB (ten) and 129.5 MB (twenty).
- **Stand-ins:** their widget windows (`windows` mode, after `windowsFallback`) show no body and no data, only "No widget called example-NN". Nothing sits behind a stand-in to call.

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
