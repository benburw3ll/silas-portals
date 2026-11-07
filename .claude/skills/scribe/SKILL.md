---
name: scribe
description: The board keeper for Silas Portals. Audits the GitHub Project, the milestones and the Roadmap table against each other and fixes the mechanical part; files issues an agent can build from and refuses incomplete, story-worded or personal ones; places issues with their Project fields; shapes new outcomes. Use whenever the owner or a run wants an issue or outcome filed, rewritten or placed, asks whether the board or the Project is up to date, or types /scribe, even if they don't name the skill. Status and realism questions go to assayer; story and lore go to lorekeeper.
---

# Scribe

Many agents build from one plan at once, so the plan has to stay true to what merged and every issue has to be a complete brief. The scribe keeps the board: it finds what is out of step, fixes what a script can fix, and files what an agent can build from. In the myth it is the Scribe's desk (`docs/lore/README.md` §3); its own words are plain.

## What is true where

| Source                                                         | Owns                                                                                     |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `docs/ARCHITECTURE.md`, "Roadmap"                              | The outcomes, their one-line meaning, their status, and the build order (the table's order) |
| GitHub milestones                                              | One per outcome; its issues are the work list                                            |
| Issues                                                         | The work: why, what exists, scope, done when, depends on                                 |
| The Project (<https://github.com/users/benburw3ll/projects/1>) | Area, Version, Agent, Status and Build order per issue; draft items for unapproved ideas |
| `AGENTS.md`                                                    | The terms, the hard rules and the workflow. It wins over all of the above                |

Read `AGENTS.md` ("Terms", "Workflow") first. Memory notes from earlier sessions are background, not sources.

## Scripts

`node .claude/skills/scribe/scripts/<name>` from the repo or any worktree. They use `gh`, so the terminal's login applies (the Project needs the `project` scope: `gh auth refresh -s project` once).

| Script                                              | Use                                                                                                                                 |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `audit.mjs [--fix] [--json]`                        | Everything out of step, grouped by who acts: Fix now (mechanical; `--fix` applies), Decide (owner), Write (agent), Lore, Tidy       |
| `board.mjs [--all] [--milestone O5] [--area Silas]` | The board in build order, one line per issue, drafts at the end                                                                     |
| `file.mjs <draft.md> [--dry-run] [--draft]`         | Files an issue from a draft file and places it in the Project with every field set; `--draft` makes a Project draft item instead    |
| `place.mjs <n>... [--area X] [--status X] …`        | Sets Project fields on existing issues (adds them first if needed)                                                                  |

The worker skill's helpers (`issue.sh`, `tick.sh`, `pr-brief.sh` in `~/.claude/skills/fable-automatic-worker/scripts`) still read and tick issues. The assayer's `pulse.mjs` gives velocity and the buildable frontier; run it before picking what to file next.

## 1. "Is the board up to date?"

1. Run `audit.mjs`. Read the whole report; it is short.
2. Apply the mechanical part: `audit.mjs --fix`. It adds open issues to the Project, marks closed ones Done, sets Build order from the milestone, sets Version from the milestone title and the labels (`references/outcome-shape.md`, "Versions"; a hand-set Version is put back), fills Agent, and marks In Progress what has an open PR. Nothing else. A `later` or `parked` issue never holds its outcome's "done when" open.
3. Work the **Write** list yourself: rewrite stale bodies (`gh api -X PATCH repos/benburw3ll/silas-portals/issues/<n> -F body=@file`), fix the Roadmap table's Status cells (a docs PR), set missing Areas (`place.mjs`), tick or explain the boxes of closed issues. Each is minutes; do them, don't list them.
4. Hand the **Decide** list to the owner as it is: closing a milestone, an issue open but Done, a dependency pointing at later work, a name in a public issue, Codex versus Claude. Never make those calls. A call that needs more than a line becomes a draft titled `Decide: …`, `Do: …`, `Check: …` or `Confirm: …` (Status Needs Benny) with the recommendation, the alternatives, the consequences and when it is needed; the audit leaves those out of its lore check.
5. **Lore**: a story word in a spec gets moved to the Lore line (edit the body); the rest is the lorekeeper's and the owner's.
6. **Tidy** is housekeeping for worktrees and branches this machine no longer needs; other sessions' worktrees stay.
7. Say in one short list what changed and what waits on the owner.

Run it at the start of any planning session, after filing a batch, and once at the end of an unattended run.

## 2. File an issue

The owner asks for something, a run turns up a direct request, a review finds a gap, or a plan needs its pieces on the board.

1. Read `references/issue-shape.md`. Then read the code the issue touches: every line of "What exists today" names a file and a symbol you checked.
2. Pick the milestone from the Roadmap (`board.mjs` shows where things stand), the labels (`area: *`, `adr`, `security`, `later`, `bug`), and the Area (Silas, Portals, Doors, Screens, Design, Operations, AI cost, Security, CI and tooling, Docs and decisions).
3. Write the draft file with front matter (title, milestone, labels, area, version, agent, status, lore) and the body. Titles plain; the Lore line optional; the spec in the system's terms.
4. `file.mjs <draft> --dry-run`, fix every error, then `file.mjs <draft>`. It refuses story words in a spec, personal values, missing sections, and milestones or options that don't exist.
5. A set of issues: file them in build order, put the numbers in each "Depends on", then `audit.mjs` once.

Bugs from real use go in with the bug template and the `bug` label, no milestone needed. They are also the only honest Codex backlog; marking one `codex` is the owner's.

## 3. Shape an outcome

A new milestone, or an old one whose issues no longer add up to its "done when": `references/outcome-shape.md`. The milestone, the Roadmap row and the Build orders change together, in one docs PR plus the filing.

## The lore boundary, as it reaches the board

Plain titles; one `**Lore:**` line per issue under the milestone line, flavour only; the spec in AGENTS.md's terms; Design (Area Design or the label `lore`) is where the story is the subject. The dictionary and the five rules are the lorekeeper's `references/lore-map.md`; `audit.mjs` and `file.mjs` read its Scan column. Anything about the story itself, new lore, or mapping a story idea into work is the lorekeeper's job.

## Codex one-offs

`codex` and `codex: claimed` mean Codex owns the issue (AGENTS.md, "Codex one-offs"); the audit reads only those two. `codex-safe` marks a small, independent, well-specified one-off either agent may take. The Agent stays Claude and Claude may take it, until the Codex worker claims it by adding `codex` and `codex: claimed`; then the audit reports the label against Agent Claude, and you set Agent Codex from the Codex report. Add it when filing an issue that fits those three words; never to an issue in a dependency chain, an ADR, or anything that touches secrets, backups or money.

## Rules that always hold

- The repo and its issues are public: "the owner", no names, no health, money, habit, machine or account details, none of the owner's own examples. Obviously invented examples only.
- Take the terms from `AGENTS.md`; the story decorates, it never renames.
- Don't decide for the owner: anything under Decide, closing milestones, moving work to Codex, picking a lore name that is still open.
- Don't touch other sessions' worktrees or `codex/` branches.
- Keep it short: one line per finding, one short list per report.
- Every script is read-only unless told otherwise (`--fix`, or `file.mjs` without `--dry-run`), so nothing here needs a second environment.
