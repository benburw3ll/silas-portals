---
name: silas-story
description: Take one issue that the owner marked for Codex on the Silas Portals repo, solve it end to end in a pull request, and write the report Claude uses to update the board, the roadmap and the docs. Use when the owner types $silas-story, or asks Codex to take the next Silas Portals issue, a Codex one-off or a test issue. One issue per run.
---

# silas-story

Codex's lane in Silas Portals: build one issue, open one pull request, then hand a report back. Claude keeps the Project, the milestones, the roadmap, the lore and the review. You build; Claude updates everything around it.

## Before you start

1. Work in a checkout of the `silas-portals` repository (its root holds `AGENTS.md`). Read `AGENTS.md` in full, above all "Codex one-offs", "Platform" (setup, gate, hooks) and "Data, secrets and the real machine". Where it and this skill differ, `AGENTS.md` wins; say so in the report.
2. `git fetch origin`, then branch from `origin/main`. Never commit to `main`; the pre-push hook refuses it.
3. Run `pnpm install` once in the checkout, so the git hooks work.

## Pick one issue

- If the owner named an issue number in the prompt, that is the one. Naming it is the hand-over.
- Otherwise list the open ones marked for you: `gh issue list --label codex --state open --json number,title,labels,milestone`. Skip any labelled `codex: claimed`. Take the one in the earliest milestone, then the lowest number.
- If none is marked, do not pick from the `codex-safe` issues yourself. List them and ask the owner which one.
- Read the whole issue: Why, What exists today, Scope, Boundaries, Done when, Depends on. A "For Codex" section, when there is one, overrides the rest of the issue.
- If a dependency is still open, or the issue contradicts the code, do not build. Skip to the report with the result `blocked` and the reason.
- Claim it: `gh issue edit <n> --add-label "codex: claimed"` (add `codex` too if the owner named an issue that lacks it).

## Build

- Branch `codex/<issue>-<slug>`.
- Make the smallest change that turns every "Done when" box true, inside Scope and Boundaries. Do not fix neighbouring code; note it in the report.
- Tests: the few essential ones the Done when asks for. Synthetic data only. No personal values, names or paths anywhere: code, tests, docs, commits, the PR. An example the owner gives you never goes into any of them.
- Run `pnpm check` once at the end. Fix the cause of a failure; never skip a hook (`--no-verify`).
- Commit with a Conventional Commits header (`feat(core): …`, `fix(…)`, `docs(…)`) and a short body that says why. No attribution lines and no co-author trailers.
- Push and open the pull request with `gh pr create`: the body says what changed, how it was checked and which Done when boxes are true, and ends with `Closes #<n>`. Issues and pull requests are public: write "the owner", never a name.
- Wait once for CI to finish (`gh pr checks <pr> --watch`). Do not enable auto-merge and do not merge. Claude reviews and merges.

## Never

- Touch the real machine: the data home (`%LOCALAPPDATA%\SilasPortals`), the installed app, Credential Manager, the running shell. Never run `recovery-key export`, `ai caps set` or an install. A command you hand the owner must not use `pnpm`.
- Change the Project, the milestones, the Roadmap table in `docs/ARCHITECTURE.md`, ADRs, `docs/lore/`, `docs/brand.md`, the READMEs or `AGENTS.md`. Put each one in the report under "For Claude" instead.
- Take a second issue. When the first is done, stop.

## The report for Claude

Finish with exactly one fenced block the owner can paste into Claude. It is a prompt addressed to Claude, with these parts in this order. Be candid: the trouble log is the point of a test run, and it is useful on every run.

```text
Claude: Codex ran silas-story on issue #<n> (<title>). Review PR #<pr>, merge it if it passes, and bring the board in step.

Result: done | partly | blocked
PR: <url>   Branch: codex/<n>-<slug>   Head: <short sha>
Checks: pnpm check <pass/fail, which step>; CI <pass/fail, which job>

Done when:
- [x] or [ ] <each box, with the evidence: test name, file, command>

Changed: <files, one line each>
Not verified: <anything you could not run or see>

Trouble log (one line each: what happened, how long it cost, what would have prevented it):
- <tool, sandbox or permission problems; Windows quirks; hook or CI failures; an unclear or wrong spec; AGENTS.md or issue text that contradicted the code; slow steps; anywhere you guessed>

Suggested changes (to AGENTS.md, the issue template, the issue itself or this skill):
- <one line each, or "none">

For Claude to update:
- Project: Status for #<n>, Agent stays Codex; remove the label `codex: claimed`
- Issue #<n>: tick its boxes; comment with the PR
- Roadmap table / ADRs / lore / docs: <what, or "none">
- Follow-up issues to file (title and one line why): <list, or "none">

Steps for Claude: 1. Review the PR against the issue's Done when (code-review). 2. If it passes, merge it (squash, delete the branch); never push to a codex/ branch. 3. With the scribe skill, apply "For Claude to update" and run its audit. 4. Turn the trouble log into fixes for AGENTS.md, the issue template or this skill, as a docs PR.
```
