---
name: codex-silas-story-worker
description: Codex's worker for Silas Portals. Picks the batch Codex should take next from the planning board (the first free issue and the other free ones of its milestone and label, or the issue the owner names), claims it, builds it in one worktree, opens one pull request for the batch, waits for CI, and ends with a report the owner pastes back to Claude. Use when the owner types $codex-silas-story-worker, asks Codex to "take the next Silas Portals story", "pick off a codex-safe issue", "do some Codex work on the board" or names an issue for Codex. One batch and one pull request per run; no merge.
---

# codex-silas-story-worker

Claude drives Silas Portals: it keeps the Project, the milestones, the roadmap, the lore, the reviews and the merges. You pick off a batch of small, well-specified stories (often just one), build them, and hand back one pull request and a report. One pull request for the batch, not one per issue: each pull request costs Claude a review and a merge (ADR-0042). The report is half the job: Claude uses it to review your work and to fix this skill, so a run with trouble and an honest log is worth more than a quiet one.

The commands are PowerShell. Each shell call starts fresh, so begin every call that uses them with these two lines (`$S` is this skill's folder; `$R` is the owner's main checkout, which you only fetch from and add worktrees to):

```powershell
$S = "$HOME\.codex\skills\codex-silas-story-worker"
$R = "$HOME\silas-portals"
```

Write down the time you start; the report asks how long each step took.

## 1. Pick a batch

Run the picker. It reads the issues, the Project and the open PRs over REST and prints one pick with the reason, the batch that goes with it, then every other candidate and why it was skipped:

```powershell
node "$S\scripts\pick.mjs"              # no issue named
node "$S\scripts\pick.mjs" --issue 301  # the owner named one: is it free?
```

What it does, so you can check it: candidates are open issues labelled `codex` (the owner handed them to Codex) and then `codex-safe` (small one-offs the owner lets you take when nothing `codex` is free). It skips `codex: claimed`, Project Status Done, In Progress or Needs Benny, Version other than v1, `parked`/`later`, an open PR or a remote branch already on the issue (`<type>/<n>-…`), an open "Depends on", and an issue with no "Done when". It ranks `codex` first, then the Project's Build order, then the lowest number. The batch is the pick plus every other free issue with the same label (`codex` or `codex-safe`) in the same milestone, in that order.

- Exit 0: take the batch (the `BATCH` line). If the owner named an issue and it prints FREE, take that one alone.
- Exit 3 (nothing free, or the named issue is NOT FREE): build nothing. Go to step 6 with Result `blocked`, and paste the picker's output into the report.
- Exit 2 (the board could not be read): wait two minutes and run it once more. Never pick by reading the board yourself; the picker is what keeps you off Claude's work.

Claim each issue of the batch right away, over REST, then run the picker with `--issue <n>` once more for each (it should now say "already codex: claimed"; anything else means a Claude session got there first, so remove your labels from that issue and drop it from the batch; if none is left, stop as `blocked`):

```powershell
gh api -X POST repos/benburw3ll/silas-portals/issues/<n>/labels -f "labels[]=codex" -f "labels[]=codex: claimed"
gh api -X POST repos/benburw3ll/silas-portals/issues/<n>/comments -f body="Codex claimed this issue (codex-silas-story-worker). A pull request follows."
```

Adding `codex` to a `codex-safe` issue is how it moves to you; Claude's workers skip anything labelled `codex`. Leave the Project alone: Claude sets Agent and Status from your report.

## 2. Set up a worktree

Never work in `R` itself: it holds leftover files that fail the gate, and Claude sessions use it. Make your own worktree from `origin/main`, with a branch `codex/<n>-<slug>` (`<n>` is the batch's first issue; slug: three or four words from its title, lower case, dashes):

From here on, add a third line to every call: `$W = "$HOME\codex-worktrees\silas-<n>"`. Pass `$W` to every command (`git -C $W`, `pnpm -C $W`) instead of relying on `cd`: a call that forgets the `cd` runs in `R`, with whatever Node and pnpm that folder resolves to.

```powershell
git -C $R fetch origin
git -C $R worktree add $W -b codex/<n>-<slug> origin/main
```

Check the toolchain in the worktree before installing anything. Node's major version must match `$W\.node-version` (26), and `pnpm -C $W --version` must print 12.x (the root `package.json` pins it in `packageManager`). If pnpm is older, run `npm i -g pnpm@12`, and check again in a fresh call, since the old one can stay first on PATH; if Node is wrong, stop as `blocked` (installing Node is the owner's). Then:

```powershell
pnpm -C $W install
```

If the branch or folder exists from a stopped run, read what is on it before you reuse or remove it, and say which in the report. `pnpm install` must run in the worktree: it installs the git hooks, and the pre-push hook refuses pushes to `main`. The pre-commit hook may say gitleaks is not installed; its built-in checks still run and CI runs gitleaks, so that is fine.

Then read, in the worktree: `AGENTS.md` in full (above all "Codex one-offs", "Platform", "Data, secrets and the real machine", "Verify a change"), and each whole issue of the batch: Why, What exists today, Scope, Boundaries, Done when, Depends on. A "For Codex" section, when there is one, overrides the rest of its issue; without one, the issue body is the spec. Where `AGENTS.md` and this skill differ, `AGENTS.md` wins; log it.

If an issue contradicts the code (a file, function or name it lists does not exist or does something else), drop it from the batch before building it: remove your labels from it and say what you found in the report. If no issue is left, stop: Result `blocked`.

## 3. Build

- Build the batch's issues in the picker's order, all on the one branch. For each, the smallest change that turns every "Done when" box true, inside its Scope and Boundaries. Neighbouring problems go in the report, not the diff. There is no size limit on the pull request.
- Tests: the few essential ones the Done when asks for, next to the existing tests for that code. Synthetic data only, temp folders for any home (`mkdtemp`), never a real path or name. `scripts/check-personal.ts` refuses personal values and the gate runs it.
- A dev smoke run is optional. In that call, set `$env:SILAS_HOME = Join-Path $W '.dev-home'`, `$env:SILAS_AI_CLIENT = 'fake'` and `$env:SILAS_TELEGRAM_CLIENT = 'fake'` before `pnpm -C $W dev`; `scripts/dev.ts` otherwise accepts inherited values. After stopping, read the `pid` in `$W\.dev-home\core.json`. If no process has that PID, the file is stale and may be removed. If one does, inspect its command line with `Get-CimInstance Win32_Process -Filter "ProcessId = <pid>"`; stop it only when the command line names `$W\apps\core\src\main.ts`. If it does not match, leave the process and file alone and report the mismatch.
- Never touch the real machine: `%LOCALAPPDATA%\SilasPortals`, the installed app, Credential Manager, the owner's shell profile. Never run `recovery-key export`, `ai caps set`, an install or the desktop shell against the real home.
- Do not edit the Project, the milestones, the Roadmap table in `docs/ARCHITECTURE.md`, ADRs, `docs/lore/`, `docs/brand.md`, the READMEs, `AGENTS.md` or this skill. Each change you would make goes in the report.

## 4. Check, commit, push

- Run the checks for what you touched from "Verify a change" in `AGENTS.md` while you work (a single test file: `pnpm -C $W test <path>`), then `pnpm -C $W check` once at the end. It runs format, static checks, lint, typecheck and every test, and takes several minutes on Windows; run it with a long timeout. `pnpm -C $W format` fixes formatting. Fix the cause of a failure; never `--no-verify`.
- `git -C $W status`, and make sure nothing under `data/`, `secrets/`, `archive/` or `.dev-home/` is staged.
- One commit per issue, Conventional Commits: `feat(core): …`, `fix(<plugin>): …`, `test(…)`, `docs(…)`, with a short body that says why and ends with a line `Refs #<n>`, so the squashed commit on `main` still says which change was which issue. No attribution lines, no co-author trailers.
- `git -C $W push -u origin codex/<n>-<slug>`.

## 5. Open the pull request and wait for CI

Write the body to a file outside the worktree (for example `$env:TEMP\pr-<n>.md`): what changed and why, how it was checked, each issue's Done when boxes with their evidence, and last a `Closes #<n>` line for each issue of the batch (`Refs #<n>` for one only partly done). Write "the owner", never a name. When the batch spans several plugins, the title's scope is the milestone's outcome or area. Open it over REST (`gh pr create` is GraphQL and was rate-limited on the first runs):

```powershell
gh api -X POST repos/benburw3ll/silas-portals/pulls -f title="<type>(<scope>): <summary>" -f head=codex/<n>-<slug> -f base=main -F body=@$env:TEMP\pr-<n>.md --jq .html_url
```

Then wait for CI once, over REST, on the commit you pushed:

```powershell
node "$S\scripts\wait-ci.mjs" (git -C $W rev-parse HEAD)
```

It polls once a minute and exits 0 when every check passed, 1 with the failing jobs' links, 2 on a timeout. On a failure, read the log (`gh run view --log-failed --job <job id>`), fix the cause, push again and wait once more; at most two fix rounds, then report it as `partly` with the failure. Never use `gh pr checks --watch` (it polls GraphQL every few seconds), never enable auto-merge and never merge: the repo has no enforced ruleset while it is private, so auto-merge would merge unreviewed.

## 6. The report for Claude

Finish with exactly one fenced block the owner can paste into Claude, and nothing after it. It is a prompt addressed to Claude. Fill every part; write "none" rather than leaving one out.

```text
Claude: Codex ran codex-silas-story-worker on issues #<n>, #<m> (<titles>). Review PR #<pr>, merge it if it passes, bring the board in step, and fix the worker skill from the trouble log.

Result: done | partly | blocked
Picked: #<n> because <the picker's Why line, or "named by the owner">; batch: <#n, #m, or "the pick alone">; dropped from the batch: <#n reason, or "none">; other candidates: <#n reason, one per line, or "none">
PR: <url>   Branch: codex/<n>-<slug>   Head: <short sha>   Worktree: <path>
Checks: pnpm check <pass/fail, which step, minutes>; CI <pass/fail, which job>
Time: <start> to <end>; pick <min>, setup <min>, build <min>, pnpm check <min>, CI wait <min>

Done when (under each issue's number):
- [x] or [ ] <each box, with the evidence: test name, file, command>

Changed: <files, one line each>
Not verified: <anything you could not run or see, or "none">
Neighbouring problems seen, not fixed: <one line each, or "none">

Trouble log (one line each: what happened, minutes lost, what would have prevented it):
- <sandbox, permission or network refusals and what you asked to escalate; gh auth or API errors; Windows and PowerShell quirks; hook or CI failures; slow steps; text in this skill, AGENTS.md or the issue that was unclear, wrong or contradicted the code; anywhere you guessed>

Suggested changes (each: the file, the change, why):
- <this skill (docs/codex/codex-silas-story-worker/), its scripts, AGENTS.md, the issue template or the issue; or "none">

For Claude to update:
- Project: each issue of the batch Agent Codex, Status <In Progress until merged, then Done>; remove the label `codex: claimed` after the merge
- Each issue: tick its boxes; comment with the PR
- Roadmap table / ADRs / lore / docs: <what, or "none">
- Follow-up issues to file (title and one line why): <list, or "none">

Steps for Claude: 1. Review the PR against each issue's Done when (code-review, one pass for the PR). 2. If it passes and the "pnpm check" check on its head is green, merge it by hand (squash, delete the branch); never push to a codex/ branch and never use --auto. 3. With the scribe skill, apply "For Claude to update" and run its audit. 4. Turn the trouble log and suggested changes into commits on the next batch's branch changing docs/codex/codex-silas-story-worker/ (and AGENTS.md where needed); docs ride along, never a PR of their own, then tell the owner to reinstall the skill in Codex. 5. Remove Codex's worktree once the PR is merged: git worktree remove <path>.
```
