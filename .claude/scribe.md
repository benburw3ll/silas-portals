# The scribe in Silas Portals

The user-level `scribe` skill (`~/.claude/skills/scribe`) keeps this repo's board. It reads `.claude/board.json` (the repo, Project 1, the Roadmap file, the gate, the areas and labels, codex off, the lore map) and this page (the sources, the rules and what only this repo does). Its scripts run from this checkout or any of its worktrees: `node ~/.claude/skills/scribe/scripts/<name>.mjs`. In the myth it is the Scribe's desk (`docs/lore/README.md` §3); its own words are plain.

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
- Don't decide for the owner: anything under Decide, closing milestones, picking a lore name that is still open.
- Don't touch other sessions' worktrees.

## What only this repo does

- **Facts:** `.claude/scribe-facts.mjs` replaces the built-in view, so `facts.mjs <plugin-id | path>` gives a plugin's manifest line, its actions, events and output keys, its widget's frame, imports, size and tests, or a file's imports, exports and functions. Run it before opening any `ui/index.tsx` or `contract.ts`; open the file only for the lines a scope depends on.
- **Good issues to read first:** #145, #148 and #159 (`gh api repos/benburw3ll/silas-portals/issues/145 --jq .body`).
- **Scope** is grouped by part (core, SDK, hub, Telegram, docs). **Boundaries** always include: no AI at run time, nothing on by default, nothing changes without the owner's OK, logs hold ids and counts only. "Done when" tests use a fake clock.
- **A screen issue** carries a `**Design:**` line under the milestone line pointing at the design page's section (`docs/design/v1-screens.md` for anything on a screen) and the mockup's file name, and says how exact the mockup is.
- **The lanes** (the Roadmap, 2026-11-22): the Roadmap's tables are, in order, Everyday, Advanced (up to three outcomes at a time, each in its own run), Later and parked, Done. A new outcome's row goes into the table of its lane, and a closed outcome's row moves to the end of Done. A finding from use is a `bug` issue with no milestone; the audit and the workers sort it, and the real-model eval's milestone ("The Proving Ground · Silas on the real model", which has no outcome code and no row), before every outcome.
- **Ideas:** the owner's "idea: …" becomes a draft with `file.mjs --draft`, titled `Idea: …`, with one line and nothing more. Never scope one until the owner picks it; the audit lists an idea nobody touched for 60 days and `--fix` archives it.
- **The owner's calls are few** (AGENTS.md, "Workflow"): a `Decide:` draft only for what cannot be undone, money and the AI caps, security and privacy, the owner's own hands, or what the product is for. Anything else, the builder decides and says so in the PR.
- **No cue the owner did not ask for:** cut a reminder, nudge, alert, light cue or default automation from any story that adds one unasked, even "shipped off", and say where the owner makes it instead (asking Silas, or Red Light).
- **A Status cell** says the state in words, never a count that goes stale ("Built except #682", not "5 of 8 closed").
- **The Build order line** is the "Build order" row of the field table below ("O22 = 1, O27 = 2, …, O5–O6 = 10–11, …": a range only where the codes run on; `board.json` names this page as its `buildOrderFile`). `outcome.mjs new` rewrites it; run `pnpm format` on `docs/ARCHITECTURE.md` afterwards (this page is hand-kept: `.claude/` is outside Prettier). The audit sets the Build order of open issues only: a closed issue keeps the number it had.
- **Versions:** no suffix is v1, which any run takes in build order (there is no testing week: testing is daily use, the owner's word of 2026-11-22); `(v1.1)` is an Advanced outcome waiting its turn, taken only as a run's focus (O5, O6, O20, O25, O15); `(later)` and `(parked)` are Later (O7–O11). The Roadmap row repeats the suffix (`O5 Silas the coach (v1.1)`).
- **The owner's profile README** (`benburw3ll/benburw3ll`) draws the outcomes from the milestones every three hours: a new milestone appears there by itself.
- **The assayer's pulse:** `node .claude/skills/assayer/scripts/pulse.mjs` gives velocity and the buildable frontier; run it before picking what to file next and at the start of a findings run. The worker skill's helpers (`issue.sh`, `tick.sh`, `pr-brief.sh` in `~/.claude/skills/automatic-worker-lib/scripts`) still read and tick issues.

## The Project's fields

`AGENTS.md` ("Workflow") says every new issue goes into the Project with Area, Version and Agent set (Build order and Status too when known). `file.mjs`, `place.mjs` and `audit.mjs` set them; by hand, add the issue, then set each field from the table below (`gh project field-list 1 --owner benburw3ll --format json` re-reads the ids):

```sh
gh project item-add 1 --owner benburw3ll --url <issue url> --format json --jq .id   # prints the item id
gh project item-edit --project-id PVT_kwHOBKmb4s4BqjlA --id <item id> --field-id <field id> --single-select-option-id <option id>
gh project item-edit --project-id PVT_kwHOBKmb4s4BqjlA --id <item id> --field-id PVTF_lAHOBKmb4s4BqjlAzho6O1Q --number <n>   # Build order
```

| Field                    | Field id                         | Options (option id)                                                                                                                                                                                                                                                                                                                         |
| ------------------------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Area                     | `PVTSSF_lAHOBKmb4s4BqjlAzho6PbE` | Design `a7cbc41f`, Security `4e1dbab4`, Silas `4dba7e91`, Portals `68c4d0ba`, Doors `9acc93e0`, Screens `b4f88399`, Operations `a013a93d`, AI cost `eb814628`, CI and tooling `37128253`, Docs and decisions `46c8aeec`                                                                                                                     |
| Version                  | `PVTSSF_lAHOBKmb4s4BqjlAzho6O1M` | v1 `d1cdd4ad`, v1.1 `01745bd9`, Later `3a7e8972`                                                                                                                                                                                                                                                                                            |
| Agent                    | `PVTSSF_lAHOBKmb4s4BqjlAzho6O1U` | Claude `2229b588` (Codex `819650bd` is history). A hint, never routing                                                                                                                                                                                                                                                                      |
| Status                   | `PVTSSF_lAHOBKmb4s4BqjlAzho6OwE` | Todo `9dd9c4b0`, In Progress `1134ee5e`, Done `0a63b235`, Needs Benny `857b39d5`                                                                                                                                                                                                                                                            |
| Build order (`--number`) | `PVTF_lAHOBKmb4s4BqjlAzho6O1Q`   | The outcome's place in the Roadmap: O22 = 1, O27 = 2, O21 = 3, O19 = 4, O28 = 5, O32 = 6, O35 = 7, O37 = 8, O2 = 9, O34 = 10, O29 = 11, O31 = 12, O30 = 13, O33 = 14, O36 = 15, O5–O6 = 16–17, O20 = 18, O25 = 19, O15 = 20, O7–O11 = 21–25, O1 = 26, N1–N6 = 27–32, O4 = 33, O12 = 34, O16 = 35, O18 = 36, O13–O14 = 37–38, O17 = 39, O23–O24 = 40–41, O26 = 42, O3 = 43 |

## Lore

Plain titles; one `**Lore:**` line per issue under the milestone line, flavour only (`**Lore:** _One or two sentences from the story. (chronicle 2026-11-06)_`); the spec in AGENTS.md's terms. Design (Area Design or the label `lore`) is where the story is the subject. The dictionary and the five rules are the lorekeeper's `references/lore-map.md` (board.json `loreMap`); `audit.mjs` and `file.mjs` read its Scan column. A word in code (backticks or a fenced block) or in a path (next to a `/` or `\`) names a file, not the story, and isn't counted. If an outcome came from the chronicle, every issue carries the Lore line; the milestone's description stays plain unless the owner has answered open question 5 (acts). Anything about the story itself, new lore, or mapping a story idea into work is the lorekeeper's.

## Codex

Retired (AGENTS.md, "Codex (retired)"). `board.json` says `codex: false`, so the audit and `file.mjs` ignore Codex. Never add `codex`, `codex: claimed` or `codex-safe`; every issue's Agent is Claude, and an issue that still carries one of those labels is Claude's like any other.

Bugs from real use go in with the bug template and the `bug` label, no milestone needed.
