# CI on the owner's runners

While the repo is private, CI runs on the owner's own Windows runners, not on GitHub's. A private repo on the free plan has 2,000 Actions minutes a month, and this repo's CI spends them in about a day; the owner's runners cost none. While the repo is public, CI runs on GitHub's runners and none of this applies.

The switch is the repo variable `CI_RUNNER` (`.github/workflows/ci.yml`, its header comment):

- **Private:** `CI_RUNNER=silas`. Every job runs on a runner with the label `silas`; the steps that only GitHub's runners need (downloading pnpm, the pnpm cache, installing Playwright's Chromium, `rust-cache`) are skipped.
- **Public:** `CI_RUNNER` unset. Delete it before the repo is ever public again, so no stranger's pull request runs on the owner's PC.

## What a runner is

- **Name and label:** `silas-pc-1`, `silas-pc-2`, … each with the label `silas`. Several runners on the one PC let the jobs of a PR run side by side.
- **One folder per runner** (for example `C:\ghr\r1`, `C:\ghr\r2`, … under one runners' folder), each with its own copy of the runner, run as a Windows service.
- **On the PATH its service sees:** pnpm 12, gitleaks (the `secrets` job runs it instead of the docker image), cargo-deny (the `rust-advisories` job), and rustup, which installs the shell's pinned toolchain from `apps/desktop/src-tauri/rust-toolchain.toml`, with the VS Build Tools C++ workload. CI's jobs get Node from `setup-node` (the version in `.node-version`), but `profile-watchtower.yml` has no such step and runs the `node` on that PATH, so Node goes there too, with Git for Windows (Git Bash and ssh).
- **Env per runner** (the `.env` file in the runner's folder): `SILAS_E2E_PORT`, a different port on each runner, since the UI smoke of several runners runs on one machine; `SILAS_E2E_CHANNEL=msedge`, so the UI smoke uses the installed Edge (`apps/ui/playwright.config.ts`).
- **A kept workspace:** each job checks out with `clean: false` and then runs `git clean -ffdx -e node_modules -e target`, so `node_modules` and the Rust target stay between runs and `pnpm install` only tops them up. The checkout's own clean failed on long paths under `node_modules` and re-cloned every job (2026-11-20).
- **Job names:** the `empty home` job runs on the runners only, so it is named `empty home (silas)` instead of `empty home (ubuntu-latest)` and `empty home (windows-latest)`.

## Two traps

- **Never turn `Swatinem/rust-cache` back on for self-hosted runners, nor its `cache-bin`.** Its save step deletes every file that was in `~/.cargo/bin` when the job started; on runners that share the owner's home, that is the owner's rustup and cargo launchers (gone twice on 2026-11-08). `ci.yml` skips the action when `CI_RUNNER` is set and keeps `cache-bin: 'false'` for GitHub's runners.
- **The console windows.** Windows hands some of a job's console programs to Windows Terminal, which opens a window for each on the owner's desktop. Closing one kills the CI step inside it. `scripts/ci/hide-ci-windows.ps1` hides them instead: it touches only windows of a Windows Terminal that Windows started itself whose title is a path inside the runners' folder, and runs until the file `stop-hide-ci-windows` exists in that folder or its PowerShell process ends.

## Who does what

### The owner's steps

These are the owner's, on the owner's PC; a session never registers a runner.

1. **Get a registration token** (valid for an hour): `gh api -X POST repos/benburw3ll/silas-portals/actions/runners/registration-token --jq .token`.
2. **Register each runner** in an admin terminal: download the Windows x64 runner from the repo's Settings → Actions → Runners → New self-hosted runner into its own folder, then in that folder `config.cmd --url https://github.com/benburw3ll/silas-portals --token <registration token> --name silas-pc-N --labels silas --unattended --runasservice`.
3. **Install the tools** above on the PATH the runner's service sees, and restart the service after a change.
4. **Set the per-runner env** in each runner's `.env` file (`SILAS_E2E_PORT=<a port of its own>`, `SILAS_E2E_CHANNEL=msedge`), and restart the service.
5. **Start the hide script before a run**, in a PowerShell window that stays open: `powershell -ExecutionPolicy Bypass -File scripts\ci\hide-ci-windows.ps1 -RunnersFolder <the runners' folder>` (`-List` shows what it would hide and does nothing). To stop it, create `stop-hide-ci-windows` in the runners' folder or close that window; the next start deletes that file. Start it as the same user and elevation as the runners' terminals, or it can't read their command lines and hides nothing (`-List` shows it).

### A session's steps

- **Switch CI to the runners** with `gh variable set CI_RUNNER --body silas`, only after both of these hold:
  - `gh api repos/benburw3ll/silas-portals --jq .private` prints `true`;
  - `gh api repos/benburw3ll/silas-portals/actions/runners --jq '.runners[] | select(.status == "online") | .name'` lists at least one runner.
- **Switch it back** with `gh variable delete CI_RUNNER` before the repo is ever public again.
- **Merge** on the private path (AGENTS.md "Merging"): wait for a green `pnpm check` check-run on the head commit, then merge without `--auto`.
