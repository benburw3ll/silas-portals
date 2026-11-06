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
3. **Back up.** The database is copied to `<home>\backups\silas-portals-<time>-install.db` as it is, without migrating it. The newest five are kept.
4. **Quit.** It asks the running app to quit (`SilasPortals.exe --quit`) and waits until nothing runs from the install folder: neither the shell nor the Node that runs core. Windows would let the folder be renamed under a running app, so the command looks at the programs themselves.
5. **Swap.** `<install>` becomes `<install>.prev`, replacing an older one, and `<install>.new` becomes `<install>`.
6. **Start.** Through Explorer, so the app doesn't end with your terminal.
7. **Health.** Within 30 seconds the new build must answer on `/v1/health` (found through `<home>\core.json`) with the stage's build id, and its Telegram poller must be polling when Telegram is on. It has to hold that for 3 seconds.

`<install>` is `%LOCALAPPDATA%\Programs\SilasPortals` and `<home>` is `%LOCALAPPDATA%\SilasPortals`.

## When the new build isn't healthy

The command asks it to quit, puts `<install>.prev` back, starts it, and says why the new build failed. The stage is untouched, so a fixed build installs with the same line.

One case is left alone: the new build has already migrated the database, for core or for a portal that had tables before. The previous build refuses a database like that, so swapping back would leave no app at all. The command then leaves the new build in place and names the backup it took in step 3. A brand-new portal's tables don't count: the previous build ignores them.

## Roll back

```powershell
& "<stage>\install.cmd" --rollback
```

This puts `<install>.prev` back and checks it the same way. Run it from a staged build's folder, never from the install folder: the command's own Node would count as the app still running. Any stage that has `install.cmd` will do. Keep the terminal's current folder outside the install folder too.

It refuses, and changes nothing, when the database has moved on since the previous build ran (the same rule as above). It then names the backup from before that install. Putting a backup back by command is #71.

## The first install

The build installed before this command existed doesn't know `--quit`. It opens its hub window instead. After 20 seconds the command says so and keeps waiting, for up to 5 minutes: quit Silas Portals from its tray icon and the install carries on by itself. From then on every build knows `--quit`.

`--force` ends the app instead of waiting for you. It ends the processes that run from the install folder and the ones they started (core, the app's windows), and nothing else. Nothing is forced unless you pass it, with one exception: a new build that failed its health check and won't quit when asked is ended, so the previous one can go back.

`--quit` has been run against a dev shell on a test home, where it quit the shell and its core cleanly. The first run against the installed app is yours.

## Flags

- `--rollback`: put the previous install back.
- `--force`: end the app when it doesn't quit by itself.
- `--wait <seconds>`: how long the app gets to become healthy (30).
- `--stage <folder>`, `--to <folder>`, `--home <folder>`: another stage, install folder or data home, for trying it out away from the real ones. On a data home other than the real one the app is started directly, not through Explorer, because Explorer can't pass `SILAS_HOME` on.

The exit code is 0 when the app is healthy (or there was nothing to do) and 1 otherwise.

## What it leaves beside the install folder

- `<install>.prev`: the previous install, with `install-record.json` (the build that replaced it, the backup, and the migrations the database had). One is kept.
- `<install>.new`, `<install>.prev.old`, `<install>.rolled-back`, `<install>.lock`: working folders and the one-run-at-a-time lock. A run that ends well removes them. One that fails or is cut off may leave some; the next run clears or reuses them. If it says another install is running and none is, delete `<install>.lock`.

A run that is cut off between the two renames of step 5 leaves no `<install>` for a moment. Run the line again: it installs the stage, or `--rollback` puts `<install>.prev` back.
