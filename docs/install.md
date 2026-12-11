# Install a build

One line puts a staged build in the app's folder and checks that it runs. A session builds; the owner installs (`AGENTS.md`, "Data, secrets and the real machine"). This is a command for the machine the app is developed on. It isn't an installer or an updater, and it doesn't restore a database (#71).

## The one line

Run it in your own PowerShell. It needs no pnpm and no repo tools: the staged build brings its own Node.

```powershell
& "<stage>\install.cmd"
```

`<stage>` is the folder `pnpm desktop build` staged, `apps\desktop\dist` in the checkout that built it. The build prints the full line when it finishes.

It prints one line per step:

1. **Check.** The stage has `SilasPortals.exe`, `node.exe` and `core\` with its stamp, and it isn't the build already installed (`core\build.json`). The same build again is "nothing to do" while it is healthy; if it isn't running, the command starts it and checks it.
2. **Copy.** The stage is copied to `<install>.new`. The stage itself is never moved.
3. **Quit.** It asks the running app to quit (`SilasPortals.exe --quit`) and waits until the app no longer runs from the install folder: neither the shell nor the Node that runs `core.mjs`. Windows would let the folder be renamed under a running app, so the command looks at the programs themselves. Other short scripts on the same Node, such as Claude Code's status line, don't count; the renames in step 5 wait a few seconds for one to finish.
4. **Back up.** Once the app has quit and closed the database, it is copied to `<home>\backups\silas-portals-<time>-install.db` as it is, without migrating it, so nothing written while the command waited is missing. The newest five are kept. If the app never quits, nothing has changed and no backup is taken.
5. **Swap.** `<install>` becomes `<install>.prev`, replacing an older one, and `<install>.new` becomes `<install>`.
6. **Start.** Through Explorer, so the app doesn't end with your terminal.
7. **Health.** Within 30 seconds the new build must answer on `/v1/health` (found through `<home>\core.json`) with the stage's build id. When Telegram is on, its poller then has until 90 seconds from the start to show polling: a first poll that fails fast (a network blip, a conflict, a rate limit) only comes back after the next long poll. The command moves on as soon as both hold, and they have to hold for 3 seconds.

`<install>` is `%LOCALAPPDATA%\Programs\SilasPortals` and `<home>` is `%LOCALAPPDATA%\SilasPortals`.

## A change only in core

Most changes touch only core (`core\`): its code and, since #204, the UI, so a change to how a widget looks counts. Such a build installs in seconds, and Silas Portals keeps running: the console and its windows stay on screen and reconnect when the new core answers, as after a crash. The same line does it; the command decides.

- **Only core, proven.** Both folders' `shell.json` (written by `pnpm desktop build`) name the same shell, and every other file outside `core\`, `node.exe` included, is the same byte for byte. `SilasPortals.exe` is judged by `shell.json` alone: its bytes differ with every build, even of the same code. Anything else, an installed app from before `shell.json`, or an app that isn't running, gets the full install above.
- **The hand-off.** The command writes `<home>\core.hold`, asks the running app to restart core (`SilasPortals.exe --restart-core`), and waits until core has exited. While the hold is there, the app starts no core, so core never runs from a half-swapped folder and never two at once. It backs the database up, swaps `core\` with two renames, and deletes the hold: the app starts the new core at once. A hold that isn't written again within 2 minutes is ignored, so a run that is cut off can't keep core down.
- **The previous build** is kept in `<install>.prev` as it was installed, with its record, so `--rollback` and the "database moved on" rule work as for a full install. A rollback is always a full one.
- **When the new core isn't healthy,** `core\` is swapped back the same way (unless the new core has migrated the database), and the `<install>.prev` from before comes back.
- **When the app doesn't stop core within 15 seconds** (a build from before this, which opens its hub instead), nothing has changed, and the command does the full install.

The tray's **Restart core** (or `& "<install>\SilasPortals.exe" --restart-core`) restarts core the same way without an install.

## When the new build isn't healthy

The command asks it to quit, puts `<install>.prev` back, starts it, and says why the new build failed. The stage is untouched, so a fixed build installs with the same line.

One case is left alone: the new build has already migrated the database, for core or for a portal that had tables before. The previous build refuses a database like that, so swapping back would leave no app at all. The command then leaves the new build in place and names the backup it took in step 4. A brand-new portal's tables don't count: the previous build ignores them.

## A shell that doesn't answer

A stuck shell takes no request, so its tray can't quit it either (#1425). The command asks it, waits 10 seconds, and says "Silas Portals doesn't answer" instead of asking for a tray quit. It then waits for the app to end, and ends it itself only with `--force`.

Save a dump before you end it: in Task Manager, **Details**, right-click `SilasPortals.exe`, **Create memory dump file**. The stage never holds the shell's symbols. `pnpm desktop build` keeps them in `%LOCALAPPDATA%\cargo-target\silas-portals\symbols\<id>\silas_portals.pdb`, for the newest 20 builds. The `<id>` is the first 16 characters of the exe's SHA-256, in lower case:

```powershell
(Get-FileHash "$env:LOCALAPPDATA\Programs\SilasPortals\SilasPortals.exe").Hash.Substring(0, 16).ToLower()
```

Open the dump in WinDbg, point `.sympath` at that folder, and `~*k` prints every thread's stack. The main thread's comes first.

## Roll back

```powershell
& "<stage>\install.cmd" --rollback
```

This puts `<install>.prev` back and checks it the same way. Run it from a staged build's folder, never from the install folder: the command's own Node would count as the app still running. Any stage that has `install.cmd` will do. Keep the terminal's current folder outside the install folder too.

It refuses, and changes nothing, when the database has moved on since the previous build ran (the same rule as above). It then names the backup from before that install. Putting a backup back by command is #71.

## The first install

- The build installed before this command existed can't be asked to quit (it opens its hub window instead). Quit Silas Portals from its tray icon first, then paste the line. If you forget, the command says so after 20 seconds and waits up to 5 minutes for the tray quit. From then on every build knows `--quit`.
- Use a fresh PowerShell window, and leave it open until the command says the app is healthy.
- If the window is closed or the run is cut off, paste the same line again: it finishes what is left, or says what it found and gives the `--rollback` line.
- "The install was undone" means the old build is running again and nothing is lost. The new build is still in `<stage>`.

`--force` ends the app instead of waiting for you. It ends the processes that run from the install folder and the ones they started (core, the app's windows), and nothing else. Nothing is forced unless you pass it, with one exception: a new build that failed its health check and won't quit when asked is ended, so the previous one can go back.

`--quit` has been run against a dev shell on a test home, where it quit the shell and its core cleanly. The first run against the installed app is yours.

## Flags

- `--rollback`: put the previous install back.
- `--force`: end the app when it doesn't quit by itself.
- `--wait <seconds>`: how long core gets to answer as the new build (30). Telegram's poller gets until 90 seconds from the start, or the `--wait` time if that is longer.
- `--stage <folder>`, `--to <folder>`, `--home <folder>`: another stage, install folder or data home, for trying it out away from the real ones. On a data home other than the real one the app is started directly, not through Explorer, because Explorer can't pass `SILAS_HOME` on.

The exit code is 0 when the app is healthy (or there was nothing to do) and 1 otherwise.

## What it leaves beside the install folder

- `<install>.prev`: the previous install, with `install-record.json` (the build that replaced it, the backup, and the migrations the database had). One is kept.
- `<install>.new`, `<install>.core.new`, `<install>.prev.old`, `<install>.rolled-back`, `<install>.lock`, and `<home>\core.hold`: working folders, the one-run-at-a-time lock and the hold. A run that ends well removes them. One that fails or is cut off may leave some; the next run clears or reuses them, and puts back a `core\` a cut-off core-only run had taken out. If it says another install is running and none is, delete `<install>.lock`.
- `<install>.leftover-<n>`: a working folder that couldn't be removed because a file in it is still in use. An older build's helper that keeps running, such as the browser link's host from a build before ADR-0091, keeps that build's keyring module loaded, and Windows won't delete a loaded module. The command removes everything else, sets the rest aside under this name so the install goes on, and says so, naming what holds it (#1124: "… is still in use by the browser link host (process 1234) and was left as …; the next install clears it, or close the browser to free it now"; "an older build's helper" when it can't tell). It never waits on such a folder more than 10 seconds, and never ends the program unless `--force` was passed. Each later run removes the leftovers whose files are free by then. Closing the browser (or anything else the old build started) frees them. The browser link left the build with Amazon (ADR-0091), and since #1124 its host ends by itself once an install replaces its build, so this happens only with a host from before that.

A run that is cut off between the two renames of step 5 leaves no `<install>` for a moment. Run the line again: it installs the stage, or `--rollback` puts `<install>.prev` back.

## What the browser link left behind (ADR-0091)

The browser link and the Silas extension left the build with Amazon on 2026-12-07. An install doesn't touch what a link made outside the install folder, and a build without the link can't unlink. Nothing there reaches core any more (the token's scope answers no route), so this is tidying, whenever it suits. In your own terminal:

1. Remove the extension: open `chrome://extensions` (and `edge://extensions` if you linked Edge), and press **Remove** on Silas Portals. Until then it says it is not connected.
2. Remove the native messaging keys (one per browser; an error for a browser you never linked is fine):

   ```powershell
   reg delete "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.silasportals.browser" /f
   reg delete "HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.silasportals.browser" /f
   ```

3. Remove the link's folder in the data home (the host's files, the guide and the extension's copy):

   ```powershell
   Remove-Item "$env:LOCALAPPDATA\SilasPortals\browser" -Recurse -Force
   ```

4. Remove the link's token from Credential Manager: the generic credential whose name starts with `browser-link-`, never the `master-key-` one beside it. Find it, then delete it by the whole Target the list shows (or in Control Panel, Credential Manager, Windows Credentials):

   ```powershell
   cmdkey /list | Select-String browser-link
   cmdkey /delete:<the Target it shows>
   ```

The link's token and what the extension last said of itself stay in the database: no command removes them, the token reaches no route, and nothing reads the rest.

## What Presence left behind (ADR-0093)

Presence and its Find My helper left the build on 2026-12-11. The first install of a build without it is a full one, since `findmy\` is no longer in the stage: the swap takes it out of the install folder, and `<install>.prev` keeps it until the install after. What else stays, read by nothing:

- Presence's tables, switch and master values stay in the database, unread. So do its secrets, `presence.devices` and, if one is still stored, the Apple session `presence.apple-phone` (Presence deleted it when Apple ended it): `cli secrets list` names them, and no command deletes a secret yet.
- On the PC that builds, `%LOCALAPPDATA%\silas-portals-build\findmy` holds the helper's downloads (the embeddable Python and its packages). Nothing reads it any more; delete it whenever it suits, in your own terminal:

  ```powershell
  Remove-Item "$env:LOCALAPPDATA\silas-portals-build\findmy" -Recurse -Force
  ```
