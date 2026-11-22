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

| Check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Report field                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Scene mode: every scene window is a tool window below other apps and out of Alt+Tab (at start, with a focus view, after hide/show, activation, raising, `WS_EX_APPWINDOW`); the user's app keeps the focus; the region is set                                                                                                                                                                                                                                                            | `sceneOk` (`windowsOk`)                                |
| Scene mode: every scene page came from core, through the shell's protocol (#204)                                                                                                                                                                                                                                                                                                                                                                                                         | `sceneOk` (`servedFromCore`)                           |
| Scene mode: the focus view is owned by the scene and above it, in the pane or on the stage; the same portal again changes nothing and an unknown one is refused; no two scene rects overlap and each is inside its work area                                                                                                                                                                                                                                                             | `sceneOk` (`focusView`, `rects`)                       |
| Scene mode: two focus requests in a row leave one focus window, in the pane (or on the stage when wider), no region, clear of the tiles, above the scene, and below the user's app; Enter's view takes the keyboard and gives it back                                                                                                                                                                                                                                                    | `sceneOk` (`focusOne`)                                 |
| Scene mode (#695): a body wider than the pane goes to the stage; entering the hub closes an open body, opening a body leaves the hub, and the console opens no collection                                                                                                                                                                                                                                                                                                                | `sceneOk` (`focusOne`: `widestToStage`, `hubOrBody`)   |
| Scene mode only, with two monitors: the gate monitor unplugged by code sends the scene whole to the primary, and replugged brings it back                                                                                                                                                                                                                                                                                                                                                | `sceneOk` (`monitorUnplugged`)                         |
| Scene mode: a killed core comes back with a new scene window (a new token), the focus view closed, the same checks passing                                                                                                                                                                                                                                                                                                                                                               | `sceneKept`                                            |
| Scene mode (ADR-0031): the scene's hub opens at the hub screen's rect, rectangular with no region, above the scene and below the owner's app, over no tile; closes on leaving; the tray's Open hub is the plain hub                                                                                                                                                                                                                                                                      | `hubScreen`                                            |
| Scene mode: while core is held, the scene window shows the fallback page in the console panel's rect with no region and opens no hub; with core back, its page again and the scene's hub follows                                                                                                                                                                                                                                                                                         | `sceneFallback`, `coreSwap`                            |
| Scene mode (#395): the renderer ended as a crash ends it; the scene reloads core's page, stays the scene, and opens the hub                                                                                                                                                                                                                                                                                                                                                              | `rendererKilled`                                       |
| Scene mode (#395): core's answers refused as a bad signature is; the fallback page shows, then core's page by its own retry, and the scene opens the hub                                                                                                                                                                                                                                                                                                                                 | `scenePageRefused`                                     |
| Scene mode, last (ADR-0039): the renderer failing twice within a minute falls back: the scene closes, and the plain hub opens with `desktop=renderer` in its address, without the focus; no widget window opens                                                                                                                                                                                                                                                                          | `fallBack` (`hubOpenedWithTheCode`, `widgetWindows` 0) |
| Scene mode: how many portals core listed and how long the portal order is (`--portals <n>` adds stand-ins); with none, the focus stages are skipped                                                                                                                                                                                                                                                                                                                                      | `portals`, `belt`                                      |
| Scene mode (#695, ADR-0039): the console is placed whatever gate style the home has saved; its region open and closed, a body in its pane, the prompt not focused by the strip's control without a click; bodies kept open beside it                                                                                                                                                                                                                                                     | `style`, `sceneOk` (`console`, `kept`)                 |
| Scene mode (#974): the prompt's window is at the console's prompt rect, left out of the scene's region, under its own token; it hides and shows with the scene; no page focuses it; its title grows it and back, and grown it leaves the strip alone, closed and open, and the rail while open (#1004); it is on top while it is grown or has the focus (a grown one stays on top when it loses the focus) and at the bottom otherwise; its keys' command gives it the keyboard and back | `sceneOk` (`prompt`)                                   |
| Scene mode (#974): the prompt goes when core goes and is back in a new window when core is, after a crash and after a hold                                                                                                                                                                                                                                                                                                                                                               | `sceneKept` (`promptBack`), `sceneFallback`            |

## By hand

1. **Alt+Tab, Win+Tab and the taskbar** show no scene window. The hub, when open, is in all three like any app.
2. **Click the console:** it reacts, and stays below the windows around it.
3. **Hotkey:** Win+Shift+W hides the scene's windows, and again shows them, without taking the focus.
   - **The prompt's keys** (#504, #974): its keys (the Settings page) give the prompt at the console's foot the focus, and again give the focus back to the app you were in. When another app holds the keys, the Settings page says "Taken by another app".
   - **Finding box** (#505): its keys (Super+Shift+F unless changed on the Settings page) open a one-line box with the focus, centred on the gate monitor; Enter saves and closes it, Escape or the keys again close it. The Settings page's Findings card lists it with a thumbnail that shows only the Silas Portals windows (no other app, not the hub, not the box), and `cli findings export <folder>` writes it to a folder you name.
4. **Tray:** a left-click opens the hub; the menu shows "Core: running", and Open hub, Show/hide the desktop and Quit work. Quit closes everything, and `shell.log` says core exited with code 0.
5. **Second launch:** starting the exe again opens the hub (or brings it forward) with the focus, and the second process exits.
6. **Killed shell:** end `SilasPortals.exe` in Task Manager. Its `node.exe` (core) and `msedgewebview2.exe` processes are gone within a second.
7. **Crashed renderer:** end the `msedgewebview2.exe` renderer processes (`--type=renderer` on the command line). Every window reloads, and `shell.log` says so.
   - **Browser process** (#857): with the plain hub open from the tray, end the `msedgewebview2.exe` with no `--type=` on its command line four times within a minute. The hub comes back three times, then stays closed and `shell.log` says so in one line; the tray's Open hub opens it again.
8. **Size and DPI:** each body shows all of its content, with no scrollbars, and its text is sharp, on every monitor (set the gate monitor to each in turn on the hub's Desktop page to check).
9. **Start with Windows** (on the real data home only): the tray's switch adds and removes `Silas Portals` under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`.
10. **Memory:** `powershell -File apps\desktop\scripts\measure-tree.ps1` with the shell running. ADR-0010 has the numbers to compare against.

### Scene mode by hand (ADR-0030; the console, ADR-0039)

The scene is the only mode (ADR-0039): core reads every home as the scene in the console (#695), whatever mode and gate style it saved, so there is nothing to set first.

1. **Hotkey:** Win+Shift+W hides the scene, the focus view, the kept bodies, the prompt and the scene's hub, and shows them again, without taking the focus. The self-test checks this through the command only, since the installed app holds the keys.
2. **Alt+Tab, Win+Tab and the taskbar** show no scene window, focus view, kept body, prompt or scene hub.
3. **Closed:** the console starts closed: the strip alone, 24 px in from the bottom-left corner, with the slots as tiles in rows of three just above it. The desktop takes clicks everywhere but the tiles and the strip.
4. **A body:** a click on a portal opens the console and the portal's body in the pane, right of the rail, filling it; a tile's control does the same. The hub screen and the stage do not move. Another portal closes the open body first, and no two are ever open.
5. **Wide bodies and the page:** a body too wide for the pane opens on the stage. "Open the full page" moves the body to the hub screen, and back returns it to the pane.
6. **Closing:** the open/close control closes the body with the console, and no body window is left behind.
7. **The hub screen (ADR-0031):** the hub opens on the hub screen beside the console (above it on the portrait monitor), the plain hub's pages on an opaque plate, with no taskbar button. Every page works there, and a Settings field saves. Escape, the close control or a click elsewhere leaves. The tray's "Open hub" and a second launch open the plain hub.
8. **The prompt** (#974): a row the console's width at its foot, under the strip.
   - It is there whenever the console is, out of Alt+Tab and the taskbar, and stays when another app takes the focus.
   - Its keys and the strip's prompt control give it the focus; its keys again give the focus back to the app you were in.
   - With a maximized app over the console, its keys bring the prompt up over that app with the focus; its keys again (or a click in the app) send the row back under it.
   - Win+Shift+W hides it with the console and shows it again.
   - A result never covers the strip (#1004). With the console closed it opens over the tiles, above the strip: the chip, the clock, "Open the hub" and the open/close control show under it and work. With the console open it opens in the pane: every row of the rail shows and works. Opening or closing the console moves an open result to its other place. It is on top of other windows, and stays so, grown, when you click another app.
   - **The chat** (#1001): a line without a slash opens a thread above the row with your line and Silas's answer, the newest in view. A second line adds to it; the list of what would be saved stays in one panel under the thread, with its numbers, Save and Cancel, and changes when you say so ("leave the second one out").
   - The chat is never wider than the console, and never over the strip or the rail: closed, it is as tall as the screen allows above the strip; open, it takes the pane. It stays open when you click another app. Its close control and Escape close it; the Chat control on the row, or the next line, brings the same thread and list back.
   - After Quit and a start, the Chat control shows the same thread. "New chat" empties it, asking once first when a list waits.
   - `/` lists the commands; Enter on a free line reaches Silas; Shift+Enter adds a line.
9. **Monitors:** with the gate monitor set to a second monitor (the hub's Desktop page), unplug it: the scene comes to the primary whole. Plug it back in: the scene returns.
10. **Scaling:** at 100%, 125% and 150%, and with the taskbar on each side, the strip, the tiles, the open body and the kept bodies are on-screen, and none overlaps another.
11. **Tray:** core's status, Open hub, Show/hide the desktop, Start with Windows, Restart core and Quit; no mode line, Arrange widgets or Tidy widgets.

## The scene (#395)

The scene was validated against [the scene design](../design/desktop-scene.md)'s acceptance matrix (section 12) in 2026-11, on the look the console replaced (ADR-0039); that record is under Results. On the console the checks are the self-test's scene stages and the list above, on dev homes with the dev home's ten portals (the nine plus `example`) and with twenty: ten synthetic stand-ins (`example-02` to `example-11`) on top. A stand-in is a listing, not a plugin: it shows on the rail and in the tiles, and its glance views answer invented values. Core refuses the stand-ins on the real data home.

- **e2e:** `pnpm --filter @silas/app e2e` runs the scene's cases, the slot case once with ten portals and once with twenty (`SILAS_SYNTHETIC_PORTALS` on its own core).
- **Self-test:** set `SILAS_HOME` to a new throwaway folder in that terminal first, since the CLI's default is the real data home. Start core once from source so the home has a database, then run `pnpm desktop dev --selftest <report.json>`: one run, the scene in the console, which fails when its report says another mode or a `style` other than `console`. Run it again on new homes with `--portals 10`, and with every portal switched off (`cli plugins disable <every id>`, with the same `SILAS_HOME`).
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
| The renderer fails twice   | Scene unavailable: the hub says why              | Self-test `fallBack`                                    |

### The owner's checklist (on the real machine, after the install)

On the real data home, after installing the staged build:

1. Two monitors: the console on the chosen one, sharp at 100% and at 150%.
2. The tiles: each shows the view you chose, and keeps it after a restart.
3. A body: a portal opens its body in the pane; a body kept open is back beside the console after a restart. Unlocked with its padlock, dragged and locked, it is in the same place after a restart; Put back returns it to the row beside the console; a link in it opens in the browser (ADR-0046).
4. The hub: it opens on the hub screen beside the console; Escape leaves to the same console.
5. Alt+Tab and the taskbar show none of the scene.
6. Win+Shift+W hides and shows the whole scene.
7. The prompt: at the console's foot after a restart; its keys give it the focus and back; a command typed there runs.
8. A doorbell press changes only the doorbell's tile; a proposal waits in the hub's inbox.
9. Used the console for a few days.

## Results

### 2026-11-09, #395: the scene with ten and twenty portals (from source on main 50cb201 plus this PR, debug shell; monitors 2560×1440 at 100% and 2160×3840 at 150%)

- **Self-test, scene mode, fresh throwaway homes:** passed with ten portals (`portals` 10, `belt` 6), with twenty (`--portals 10`: 20, 6) and with every portal off (0, 0). Each run passed `sceneOk`, `sceneKept`, `rendererKilled`, `scenePageRefused`, `entryCap`, `sceneFallback` and `windowsFallback`. The renderer's page was back within 0.45 s of the kill starting (PowerShell's start included), and the refused page within 0.55 s of answers were trusted again.
- **e2e:** 15 of 15, the slot case with ten and with twenty portals.
- **Memory, idle in scene mode** (`measure-tree.ps1 -RootPid`, eight processes: the shell, core and six WebView2): ten portals 183.2 MB private working set (536 MB working set, 340 MB private bytes); twenty 175.5 MB (529 MB, 330 MB). Both are under the 372 MB bar. Twenty is not above ten, since the scene draws at most the belt's six orbs and three slots.
- **CPU and GPU, idle in scene mode, ten minutes (#394's box):** the shell's tree used 4.23% of one core (about 42 ms a second, under #163's 60) and 1.35% GPU (under 5%); core used 0.2%.
- **CPU and GPU, idle in scene mode, one hour:** the shell's tree used 3.01% of one core with ten portals (61 minutes) and 3.09% with twenty (76 minutes), about 30 ms a second, under #163's 60; core used 0.18% and 0.2%. GPU, sampled once a minute for an hour (04:03 to 05:03Z): 1.0% average and 2.6% peak with ten portals, 0.88% and 2.24% with twenty, under 5%. The shells were stopped at about 05:00, so the last three samples read 0 and the averages are about 5% low. The spike script's own GPU read failed on both hour runs (a counter instance came and went), so GPU came from a sampler that skips a failed read. After 75 minutes idle the private working set was 131.4 MB (ten) and 129.5 MB (twenty).

### Before the console

The results from the desktop before ADR-0039 (2026-11-03, M2.4 to M2.7) are in this file's git history.
