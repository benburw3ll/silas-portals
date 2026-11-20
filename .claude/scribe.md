# The scribe in Silas Portals

The user-level `scribe` skill (`~/.claude/skills/scribe`) keeps this repo's board. It reads `.claude/board.json` (the repo, Project 1, the Roadmap file, the gate, the areas and labels, codex on, the lore map) and this page (the sources, the rules and what only this repo does). Its scripts run from this checkout or any of its worktrees: `node ~/.claude/skills/scribe/scripts/<name>.mjs`. In the myth it is the Scribe's desk (`docs/lore/README.md` §3); its own words are plain.

## What is true where

| Source                                                         | Owns                                                                                        |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `docs/ARCHITECTURE.md`, "Roadmap"                              | The outcomes, their one-line meaning, their status, and the build order (the table's order) |
| GitHub milestones                                              | One per outcome; its issues are the work list                                               |
| Issues                                                         | The work: why, what exists, scope, done when, depends on                                    |
| The Project (<https://github.com/users/benburw3ll/projects/1>) | Area, Version, Agent, Status and Build order per issue; draft items for unapproved ideas    |
| `AGENTS.md`                                                    | The terms, the hard rules and the workflow. It wins over all of the above                   |

Read `AGENTS.md` ("Terms", "Workflow") first. Memory notes from earlier sessions are background, not sources.

## Rules that always hold here

- Issues are written as public (`visibility: public`): the repo was public until 2026-11-20 and a public starter is planned. "The owner", never a name; no health, money, habit, machine, account or chat details; none of the owner's own examples. Obviously invented examples only (`Example Portal`, `Habit A`). `file.mjs` refuses a user folder, a time zone, an email address and the owner's name.
- Take the terms from `AGENTS.md`; the story decorates, it never renames.
- Don't decide for the owner: anything under Decide, closing milestones, moving work to Codex, picking a lore name that is still open.
- Don't touch other sessions' worktrees or `codex/` branches.

## What only this repo does

- **Facts:** `.claude/scribe-facts.mjs` replaces the built-in view, so `facts.mjs <plugin-id | path>` gives a plugin's manifest line, its actions, events and output keys, its widget's frame, imports, size and tests, or a file's imports, exports and functions. Run it before opening any `ui/index.tsx` or `contract.ts`; open the file only for the lines a scope depends on.
- **Good issues to read first:** #145, #148 and #159 (`gh api repos/benburw3ll/silas-portals/issues/145 --jq .body`).
- **Scope** is grouped by part (core, SDK, hub, Telegram, docs). **Boundaries** always include: no AI at run time, nothing on by default, nothing changes without the owner's OK, logs hold ids and counts only. "Done when" tests use a fake clock.
- **A screen issue** carries a `**Design:**` line under the milestone line pointing at the design page's section (`docs/design/v1-screens.md` for anything on a screen) and the mockup's file name, and says how exact the mockup is.
- **The Build order line** is the "Build order" row of the field table in `AGENTS.md` ("O1 = 1, N1–N6 = 2–7, O2–O4 = 8–10, O12 = 11, …": a range only where the codes run on). `outcome.mjs new` rewrites it; run `pnpm format` on `AGENTS.md` and `docs/ARCHITECTURE.md` afterwards.
- **Versions:** no suffix is v1, the candidate the owner tests and what may be fixed in the testing week (N1–N5, O1–O4); `(v1.1)` is the next board (O5, O6); `(later)` and `(parked)` are Later (O7–O11). The Roadmap row repeats the suffix (`O5 Silas the coach (v1.1)`).
- **The owner's profile README** (`benburw3ll/benburw3ll`) draws the outcomes from the milestones every three hours: a new milestone appears there by itself.
- **The assayer's pulse:** `node .claude/skills/assayer/scripts/pulse.mjs` gives velocity and the buildable frontier; run it before picking what to file next and at the start of a findings run. The worker skill's helpers (`issue.sh`, `tick.sh`, `pr-brief.sh` in `~/.claude/skills/automatic-worker-lib/scripts`) still read and tick issues.

## Lore

Plain titles; one `**Lore:**` line per issue under the milestone line, flavour only (`**Lore:** _One or two sentences from the story. (chronicle 2026-11-06)_`); the spec in AGENTS.md's terms. Design (Area Design or the label `lore`) is where the story is the subject. The dictionary and the five rules are the lorekeeper's `references/lore-map.md` (board.json `loreMap`); `audit.mjs` and `file.mjs` read its Scan column. A word in code (backticks or a fenced block) or in a path (next to a `/` or `\`) names a file, not the story, and isn't counted. If an outcome came from the chronicle, every issue carries the Lore line; the milestone's description stays plain unless the owner has answered open question 5 (acts). Anything about the story itself, new lore, or mapping a story idea into work is the lorekeeper's.

## Codex one-offs

`codex` and `codex: claimed` mean Codex owns the issue (AGENTS.md, "Codex one-offs"); the audit reads only those two. `codex-safe` marks a small, independent, well-specified one-off either agent may take. The Agent stays Claude and Claude may take it, until the Codex worker claims it by adding `codex` and `codex: claimed`; then the audit reports the label against Agent Claude, and you set Agent Codex from the Codex report. Add `codex-safe` when filing an issue that fits those three words; never to an issue in a dependency chain, an ADR, or anything that touches secrets, backups or money. A Claude issue whose dependency is `codex` is reported under Decide, never relabelled.

Bugs from real use go in with the bug template and the `bug` label, no milestone needed. They are the only honest Codex backlog: when one fits AGENTS.md's "Codex one-offs" (small, independent, well-specified), it gets a **For Codex** section (scope, files, done criteria), the label `codex` and Agent Codex, and only the owner does that.
