---
name: scribe
description: The board keeper for Silas Portals. Audits the GitHub Project, the milestones and the Roadmap table against each other and fixes the mechanical part; files issues an agent can build from and refuses incomplete, story-worded or personal ones; places issues with their Project fields; shapes new outcomes; runs a findings run from the owner's notes. Use whenever the owner or a run wants an issue or outcome filed, rewritten or placed, asks whether the board or the Project is up to date, hands over findings from using the app, or types /scribe, even if they don't name the skill. Status and realism questions go to assayer; story and lore go to lorekeeper.
---

# Scribe

Many agents build from one plan at once, so the plan has to stay true to what merged and every issue has to be a complete brief. The scribe keeps the board: it finds what is out of step, fixes what a script can fix, and files what an agent can build from. In the myth it is the Scribe's desk (`docs/lore/README.md` §3); its own words are plain.

## What is true where

| Source                                                         | Owns                                                                                       |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `docs/ARCHITECTURE.md`, "Roadmap"                              | The outcomes, their one-line meaning, their status, and the build order (the table's order) |
| GitHub milestones                                              | One per outcome; its issues are the work list                                              |
| Issues                                                         | The work: why, what exists, scope, done when, depends on                                   |
| The Project (<https://github.com/users/benburw3ll/projects/1>) | Area, Version, Agent, Status and Build order per issue; draft items for unapproved ideas   |
| `AGENTS.md`                                                    | The terms, the hard rules and the workflow. It wins over all of the above                  |

Read `AGENTS.md` ("Terms", "Workflow") first. Memory notes from earlier sessions are background, not sources.

## Scripts

`node .claude/skills/scribe/scripts/<name>` from the repo or any worktree. They use `gh`, so the terminal's login applies (the Project needs the `project` scope: `gh auth refresh -s project` once). Every read of GitHub is cached for four minutes and shared by every script (`lib.mjs cached`; `--fresh` reads anew; every write clears it), so audit, board, pulse and file in one session cost one fetch.

| Script                                                                                      | Use                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `audit.mjs [--fix] [--brief] [--json] [--fresh]`                                            | Everything out of step, grouped by who acts: Fix now (mechanical; `--fix` applies), Decide (owner), Write (agent), Lore, Tidy. `--brief` at the start of a session: counts and three lines each |
| `board.mjs [--all] [--milestone O5,N6] [--area Silas] [--drafts]`                           | The board in build order, one line per issue, drafts at the end; `--drafts` only the drafts. Several milestones in one call                                                             |
| `show.mjs <n>... [--section why,exists,scope,done,depends,refs]`                            | An issue's title, state, labels, milestone and body (or only the named sections) from the shared cache: no REST call per issue                                                          |
| `facts.mjs <plugin-id \| path>...`                                                          | The facts "What exists today" is written from: a plugin's actions, events and output keys, its widget's frame, imports, size and tests; a file's imports, exports and functions; a Rust file's items; a folder's files with their line counts and first comment. Read this, not the file |
| `file.mjs <draft.md>... [--dry-run] [--show] [--draft]`                                     | Files issues from draft files, several in one run, and places each in the Project with every field set; `--draft` makes Project draft items instead. `--show` prints the bodies. A draft with `id: x` can be depended on by a later draft of the run as `@x`, so a whole chain is one run |
| `outcome.mjs new "<code> · <Name>" --after <code> --outcome "<line>" --description <file>` | A new outcome in one step: the milestone, its Roadmap row after the given one, the Build order line in `AGENTS.md`; `--dry-run` shows the row and the line                             |
| `place.mjs <n>... [--area X] [--status X] …`                                                | Sets Project fields on existing issues (adds them first if needed)                                                                                                                      |

The worker skill's helpers (`issue.sh`, `tick.sh`, `pr-brief.sh` in `~/.claude/skills/fable-automatic-worker/scripts`) still read and tick issues. The assayer's `pulse.mjs` gives velocity and the buildable frontier; run it before picking what to file next.

## Spend less

The board is read many times a day by agents that pay for every line, so the scribe keeps its own reading short:

- `audit.mjs --brief` first; the full report only for a group you are about to work.
- `facts.mjs` before any `ui/index.tsx` or `contract.ts`: it gives the frame, the components, the output keys and the test files in twenty lines. Open the file only for the lines a scope depends on.
- One `file.mjs` run for a batch of drafts, not one per draft: one read of GitHub, one set of checks, nothing filed if any draft fails.
- `file.mjs --dry-run` prints checks and a one-line plan per draft; the body only with `--show`.
- Issue bodies come from `show.mjs <n>... --section exists,scope` (the shared cache, no REST call); `gh api repos/benburw3ll/silas-portals/issues/<n> --jq .body` only for an issue newer than the cache, never `gh issue view` (GraphQL, and the secondary rate limit).
- A folder's shape is `facts.mjs <folder>` (files, line counts, first comments), not `ls` plus `wc` plus a `sed` of each header; a Rust file's items are `facts.mjs <file.rs>`.
- A chain of issues is one `file.mjs` run with `id:` and `@id` (below), not one run per level of the chain.
- Scripts read the Roadmap from the checkout they run in: run them from the worktree whose docs are newest, never from a stale main checkout.

## 1. "Is the board up to date?"

1. Run `audit.mjs --brief`, then `audit.mjs` for any group with more than three lines. Read the whole report; it is short.
2. Apply the mechanical part: `audit.mjs --fix`. It adds open issues to the Project, marks closed ones Done, sets Build order from the milestone, sets Version from the milestone title and the labels (`references/outcome-shape.md`, "Versions"; a hand-set Version is put back), fills Agent, and marks In Progress what has an open PR. Nothing else. A `later` or `parked` issue never holds its outcome's "done when" open.
3. Work the **Write** list yourself: rewrite stale bodies (`gh api -X PATCH repos/benburw3ll/silas-portals/issues/<n> -F body=@file`), fix the Roadmap table's Status cells (a docs PR), set missing Areas (`place.mjs`), tick or explain the boxes of closed issues. Each is minutes; do them, don't list them. Briefs of v1.1 and Later issues are rewritten when their outcome is next, not before (the audit counts them under "Also"; `--json` lists them as `laterRewrites`).
4. Hand the **Decide** list to the owner as it is: closing a milestone, an issue open but Done, a dependency pointing at later work, a Claude issue waiting on one Codex owns, a name in a public issue, Codex versus Claude. Never make those calls. A call that needs more than a line becomes a draft titled `Decide: …`, `Do: …`, `Check: …` or `Confirm: …` (Status Needs Benny) with the recommendation, the alternatives, the consequences and when it is needed; the audit leaves those out of its lore check.
5. **Lore**: a story word in a spec gets moved to the Lore line (edit the body); the rest is the lorekeeper's and the owner's.
6. **Tidy** is housekeeping for worktrees and branches this machine no longer needs; other sessions' worktrees stay.
7. Say in one short list what changed and what waits on the owner.

Run it at the start of any planning session, after filing a batch, and once at the end of an unattended run.

## 2. File an issue

The owner asks for something, a run turns up a direct request, a review finds a gap, or a plan needs its pieces on the board.

1. Read `references/issue-shape.md`. Then `facts.mjs` for what the issue touches, and the code only where the scope needs a line: every line of "What exists today" names a file and a symbol you checked. `file.mjs` warns when a path named there isn't in the checkout.
2. Pick the milestone from the Roadmap (`board.mjs` shows where things stand), the labels (`area: *`, `adr`, `security`, `later`, `bug`), and the Area (Silas, Portals, Doors, Screens, Design, Operations, AI cost, Security, CI and tooling, Docs and decisions).
3. Write the draft file with front matter (title, milestone, labels, area, version, agent, status, lore) and the body. Titles plain, no quotes needed; the Lore line optional; the spec in the system's terms. A screen issue carries a **Design:** line under the milestone line pointing at the design page's section and the mockup's file name, and says how exact the mockup is.
4. `file.mjs <drafts…> --dry-run`, fix every error, then `file.mjs <drafts…>`. It refuses story words in a spec, personal values, missing sections, and milestones or options that don't exist; it warns about a missing path and about a dependency Codex owns (a Claude issue behind a `codex` issue waits on the owner: say so in the report).
5. A set of issues: give each draft an `id:` in its front matter, write `**Depends on:** @that-id` in the ones that follow, and file them all in one run in build order; `file.mjs` fills in the numbers as it goes and refuses a `@id` that points forward. Then `audit.mjs` once.

Bugs from real use go in with the bug template and the `bug` label, no milestone needed. They are also the only honest Codex backlog; marking one `codex` is the owner's.

## 3. Shape an outcome

A new milestone, or an old one whose issues no longer add up to its "done when": `references/outcome-shape.md`. `outcome.mjs new` makes the milestone, the Roadmap row and the Build order line together; the paragraph under the table, the docs PR and the issues follow, and `audit.mjs --fix` renumbers the Project.

## 4. A findings run

The owner has used the app and hands over what they saw: `references/findings-run.md` is the run's shape (read first, look at the images, facts, sort each finding, plan in one message, file, close out). Nine widget-body issues and N6 came out of the first one.

## The lore boundary, as it reaches the board

Plain titles; one `**Lore:**` line per issue under the milestone line, flavour only; the spec in AGENTS.md's terms; Design (Area Design or the label `lore`) is where the story is the subject. The dictionary and the five rules are the lorekeeper's `references/lore-map.md`; `audit.mjs` and `file.mjs` read its Scan column. Anything about the story itself, new lore, or mapping a story idea into work is the lorekeeper's job.

## Codex one-offs

`codex` and `codex: claimed` mean Codex owns the issue (AGENTS.md, "Codex one-offs"); the audit reads only those two. `codex-safe` marks a small, independent, well-specified one-off either agent may take. The Agent stays Claude and Claude may take it, until the Codex worker claims it by adding `codex` and `codex: claimed`; then the audit reports the label against Agent Claude, and you set Agent Codex from the Codex report. Add it when filing an issue that fits those three words; never to an issue in a dependency chain, an ADR, or anything that touches secrets, backups or money. A Claude issue whose dependency is `codex` is reported under Decide, never relabelled.

## Rules that always hold

- The repo and its issues are public: "the owner", no names, no health, money, habit, machine or account details, none of the owner's own examples. Obviously invented examples only.
- Take the terms from `AGENTS.md`; the story decorates, it never renames.
- Don't decide for the owner: anything under Decide, closing milestones, moving work to Codex, picking a lore name that is still open.
- Don't touch other sessions' worktrees or `codex/` branches.
- Keep it short: one line per finding, one short list per report.
- Every script is read-only unless told otherwise (`--fix`, `file.mjs` without `--dry-run`, `outcome.mjs new` without `--dry-run`), so nothing here needs a second environment.
