# 0042. One PR per batch of issues, with no size line

- Status: Accepted (2026-11-19)
- Date: 2026-11-19
- Deciders: Benny (owner: asked for much bigger and fewer PRs, and set the rules below); drafted by Claude
- Supersedes: the "One PR per step" line of [0009](0009-tooling-and-workflow.md) and the "One issue, one branch, one PR" rule in `AGENTS.md`

## Context

The rules split work very finely. One issue was one branch and one PR, and the automatic workers added a size line: a PR was at most 15 files or 600 added lines (8 and 300 for docs), and a bigger change was split into parts. In 18 days that made 440 merged PRs, with a median of about 400 changed lines, and builders split one issue into three or four PRs.

Every PR pays for its own brief, its reviewer, its CI run (about 2 minutes) and the lead's read. The workers' runs measured about 4.5 points of the 5-hour window per PR. The owner never reviews PRs one by one, so their size costs the owner nothing; their number costs usage.

## Decision

1. **One PR per batch, not per issue.** A batch is every ready issue of one outcome (or a run's whole wave) that one builder can carry. The branch has one commit per issue, whose message ends with `Refs #<n>`, so history still shows which change was which issue. The PR body has a `Closes #<n>` line for each issue it finishes. A lone issue is a batch of one.
2. **No size line.** A PR is as big as its batch. It is split only when a piece cannot land with the rest (a migration or a contract that must ship first), never for size.
3. **One review pass per PR,** scaled to it: one reviewer takes the batch's issues in turn. Security and red-zone changes still get their security reviewer, inside the same PR.
4. **Docs and chores ride along** in the batch's PR instead of getting their own.
5. **Unchanged:** `pnpm check` before opening, squash merge with `--auto`, Conventional Commits titles (the scope is the outcome or area when the batch spans several packages), no commits to `main`, and the hard rules in `AGENTS.md`.

The Codex worker follows the same rule: its picker takes the first free issue and the other free ones of its milestone and label as one batch.

## Consequences

- Fewer PRs, each bigger. A builder's start-up, a review pass, a CI run and the lead's read are paid once per batch.
- Squash merges keep the history readable: the repo's squash message lists the branch's commits, each naming its issue.
- A PR that fails CI holds back every issue in it. A builder whose context runs out before the batch is done opens the PR with the finished issues and leaves the rest to a fresh builder.
- One reviewer reads a bigger diff. Watch whether it still catches what per-issue reviews caught; if it misses, add a second reviewer for the PR, not one per issue.
- "PRs merged" stops being a measure of pace; count issues closed (the assayer already projects from them).
- Revisit if a batch PR that has to be reverted takes good work out with it often enough to matter.

## Alternatives considered

- **A higher size line** (for example 2,000 lines): still splits the big pieces that cost the most to split, and keeps a rule nobody needs while no one reviews PRs by hand.
- **One PR per issue with no size line:** removes the splitting but keeps one fixed cost per issue, and most outcomes have several small issues.
- **One PR per outcome, always:** some outcomes are too big for one builder's context, and a whole outcome waiting on its last issue holds back the rest.
