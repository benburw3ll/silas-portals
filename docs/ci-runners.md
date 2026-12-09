# CI on the owner's runners

While the repo is private, CI runs on the owner's own Windows runners, not on GitHub's. A private repo on the free plan has 2,000 Actions minutes a month, and this repo's CI spends them in about a day; the owner's runners cost none. While the repo is public, CI runs on GitHub's runners and none of this applies.

**Today the repo is public** (since 2026-12-09): `CI_RUNNER` is unset, and `silas-pc-1` to `silas-pc-6` were unregistered from the repo. Their folders stay on the PC; going private again means registering them anew (the owner's steps below) before setting `CI_RUNNER=silas`.

The switch is the repo variable `CI_RUNNER` (`.github/workflows/ci.yml`, its header comment):

- **Private:** `CI_RUNNER=silas`. Every job runs on a runner with the label `silas`; the steps that only GitHub's runners need (downloading pnpm, the pnpm cache, installing Playwright's Chromium, `rust-cache`) are skipped.
- **Public:** `CI_RUNNER` unset. Delete it before the repo is ever public again, so no stranger's pull request runs on the owner's PC.

## What a runner is

- **Name and label:** `silas-pc-1` to `silas-pc-6`, each with the label `silas`, registered to this repo. Several runners on the one PC let the jobs of a PR run side by side. The owner's other repos have runners of their own in the same folder (`h1`, `h2` for houseweaver, `b1`, `b2` for the organization's repos); they never take this repo's jobs.
- **One folder per runner** under the owner's runners' folder, `%USERPROFILE%\ghr` (`r1` to `r6`), each with its own copy of the runner. Each is started at logon by its own scheduled task (`Silas Portals CI runner N`, which reads "Ready" while its runner runs), not as a Windows service: `--runasservice` needs an admin terminal. The folder's `start.cmd` puts Git Bash, `ghr\tools` and npm's global folder on the runner's PATH.
- **On the PATH the runner sees:** pnpm 12, gitleaks (the `secrets` job runs it instead of the docker image), cargo-deny (the `rust-advisories` job), and rustup, which installs the shell's pinned toolchain from `apps/desktop/src-tauri/rust-toolchain.toml`, with the VS Build Tools C++ workload. CI's jobs get Node from `setup-node` (the version in `.node-version`), but `profile-watchtower.yml` has no such step and runs the `node` on that PATH, so Node goes there too, with Git for Windows (Git Bash and ssh).
- **Env per runner** (the `.env` file in the runner's folder): `SILAS_E2E_PORT`, a different port on each runner, since the UI smoke of several runners runs on one machine; `SILAS_E2E_CHANNEL=msedge`, so the UI smoke uses the installed Edge (`apps/ui/playwright.config.ts`); `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD`, so `pnpm install` doesn't fetch Chromium.
- **A kept workspace:** each job checks out with `clean: false` and then runs `git clean -ffdx -e node_modules -e target`, so `node_modules` and the Rust target stay between runs and `pnpm install` only tops them up. The checkout's own clean failed on long paths under `node_modules` and re-cloned every job (2026-11-20).
- **Burst runners, on demand only:** `silas-pc-7` to `silas-pc-10` (folders `r7` to `r10`, same label) are extra runners for a busy stretch. They never start by default. Their scheduled tasks (`Silas Portals CI burst runner N`) have no logon trigger, and the task `Silas Portals CI burst stop` drains and stops them after 8 hours. The user-level `ci-runners` skill starts and stops them with `scripts/runners-scale.ps1 up|down|status` (its step 8). `up` measures the PC first and starts only as many as it has room for. On 2026-11-22, six jobs at once already pinned the 8-core CPU and left about 2 GB of RAM free, so more runners would have made every job slower. `down` takes the label off before it stops a runner, so no job lands on a runner that is going away, and since 2026-11-27 it unregisters each runner it stopped, so a parked runner no longer shows on GitHub as offline; `up` registers it again.
- **The Rust job waits:** `desktop shell (Rust)` starts only after lint, typecheck, `test` and the UI smoke have finished, so the Rust build never shares the PC with them. Beside the four lint shards it made `test` and the smoke time out (#1060). The fix is the job order in `ci.yml` and the smoke's own start wait, not the number of runners.
- **Seen in the hub:** the GitHub portal's Runners view lists each runner, busy (with the job it runs), idle or offline, and folds a short "How runners work" at its foot (`plugins/github/README.md`, "The Runners view").
- **Job names:** the `empty home` job runs on the runners only, so it is named `empty home (silas)` instead of `empty home (ubuntu-latest)` and `empty home (windows-latest)`.

## A busy PC

The runners share one PC with each other and with the owner's sessions, so a test can run several times slower in CI than alone. From 2026-11-22 to 11-26, 36 of 213 CI attempts failed on a timeout, in about 50 different tests that each take under a second alone, and three lint jobs lost their runner when it was starved for CPU. On CI only, the tests therefore get more time; locally the defaults stay, so a test that grows slow is still noticed where it is written:

- **vitest** (`vitest.config.ts`): 30 s a test and 60 s a hook, against 5 s and 10 s.
- **testing-library** (`scripts/vitest-ci.setup.ts`): 10 s for a `findBy` or `waitFor`, against 1 s.
- **A core's start** (`waitForCoreFile` in `apps/core/test/helpers.ts`): three times the wait a test asks for.
- **Playwright** (`apps/ui/playwright.config.ts`): 90 s a test, 15 s an `expect` and 300 s for the server to start, against 30 s, 5 s and 120 s.

These stop the false failures; they don't make a busy PC fast. When CI is slow, fewer PRs and local `pnpm check` runs at once help; more runners don't (see the burst runners above).

## Two traps

- **Never turn `Swatinem/rust-cache` back on for self-hosted runners, nor its `cache-bin`.** Its save step deletes every file that was in `~/.cargo/bin` when the job started; on runners that share the owner's home, that is the owner's rustup and cargo launchers (gone twice on 2026-11-08). `ci.yml` skips the action when `CI_RUNNER` is set and keeps `cache-bin: 'false'` for GitHub's runners.
- **The console windows.** Windows hands some of a job's console programs to Windows Terminal, which opens a window for each on the owner's desktop. Closing one kills the CI step inside it. `scripts/ci/hide-ci-windows.ps1` hides them instead: it touches only windows of a Windows Terminal that Windows started itself whose title is a path inside the runners' folder, and runs until the file `stop-hide-ci-windows` exists in that folder or its PowerShell process ends. The machine's own copy, `%USERPROFILE%\ghr\hide-ci-windows.ps1`, covers every runner folder there (`r`, `h` and `b`), watches for 12 hours by default (`-Until <time>`) and logs to `hide-ci-windows.log` beside it.

## Who does what

### The owner's steps

These are the owner's, on the owner's PC. A session never registers a standing runner. The one exception is the burst runners: on 2026-11-22 the owner OK'd sessions registering and starting those through `runners-scale.ps1`. The exact commands (folders, the scheduled task, re-registering a runner that went offline for days) are in the user-level `ci-runners` skill, `references/setup.md`; its `scripts/runners-status.sh benburw3ll/silas-portals` shows the runners, `CI_RUNNER` and the recent runs without changing anything.

1. **Get a registration token** (valid for an hour): `gh api -X POST repos/benburw3ll/silas-portals/actions/runners/registration-token --jq .token`.
2. **Register each runner** in a normal terminal: unpack the Windows x64 runner into its own folder under `%USERPROFILE%\ghr`, copy `start.cmd` from an existing runner's folder, then in the new folder `config.cmd --url https://github.com/benburw3ll/silas-portals --token <registration token> --name silas-pc-N --labels silas --unattended` (never `--runasservice`).
3. **Start it at logon** with a scheduled task of its own (`Silas Portals CI runner N`) that runs the folder's `start.cmd`, then start the task once.
4. **Install the tools** above on the PATH the runner sees, **set the per-runner env** in its `.env` file (`SILAS_E2E_PORT=<a port of its own>`, `SILAS_E2E_CHANNEL=msedge`, `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`), and restart the runner after a change (end its task's runner process, then start the task).
5. **Start the hide script before a run**, in a PowerShell window that stays open: `powershell -ExecutionPolicy Bypass -File scripts\ci\hide-ci-windows.ps1 -RunnersFolder <the runners' folder>` (`-List` shows what it would hide and does nothing). To stop it, create `stop-hide-ci-windows` in the runners' folder or close that window; the next start deletes that file. Start it as the same user and elevation as the runners' terminals, or it can't read their command lines and hides nothing (`-List` shows it).

### A session's steps

- **Switch CI to the runners** with `gh variable set CI_RUNNER --body silas`, only after both of these hold:
  - `gh api repos/benburw3ll/silas-portals --jq .private` prints `true`;
  - `gh api repos/benburw3ll/silas-portals/actions/runners --jq '.runners[] | select(.status == "online") | .name'` lists at least one runner.
- **Switch it back** with `gh variable delete CI_RUNNER` before the repo is ever public again.
- **Merge** on the private path (AGENTS.md "Merging"): wait for a green `pnpm check` check-run on the head commit, then merge without `--auto`.
