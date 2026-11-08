# The lore map: story words and what they mean in the system

The dictionary between the myth in `docs/lore/` and the terms in `AGENTS.md` ("Terms"). Read it both ways: when the owner speaks in lore, find the system term before writing anything; when a Design task needs the story, find the lore word for a system part. The terms in AGENTS.md win over everything here. The chronicle (`docs/lore/chronicle.md`) is canon; this table only repeats it, and it is wrong wherever the chronicle has moved on.

The scribe's `audit.mjs` and `file.mjs` read this table: a row whose **Scan** cell is `yes` names words that may not appear in an issue's engineering sections (anything but its **Lore:** line), unless the issue is labelled `lore` or its Area is Design. Keep the first column to the story's own words, separated by commas.

| Lore word                                                                            | System term                                                                                                            | Where it is defined                                | Scan |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ---- |
| Silas, the goblin                                                                    | Silas, the assistant, the one brain. Its name and voice are owner settings.                                            | AGENTS.md Terms, ADR-0022, brand.md                | no   |
| the Patron                                                                           | the owner                                                                                                              | docs/lore/README.md §3                             | yes  |
| the Scribe                                                                           | the planning role: this skill, and whoever files issues and keeps the board in order                                   | docs/lore/README.md §3                             | yes  |
| the Hexwright                                                                        | the core and SDK role: `apps/core`, `packages/sdk`, plugin logic, automations, `pnpm check`                            | docs/lore/README.md §3                             | yes  |
| the Inkmourner                                                                       | the design role: `apps/ui`, `packages/ui`, `docs/readme` art, themes (O8)                                              | docs/lore/README.md §3                             | yes  |
| the Stonebinder                                                                      | the shell, scripts, CI and release role: `apps/desktop`, `scripts/`, `docs/install.md`                                 | docs/lore/README.md §3                             | yes  |
| the Hushkin, the crew, the helpers                                                   | the crew's species (working name); the agents and skills that work the board                                           | docs/lore/README.md §3                             | yes  |
| the Overlord Watchtower, the Watchtower, Overlord Tower                               | the hub (core); on the desktop, the hub's pages reached through the gate (O12, `docs/design/desktop-scene.md`). "Overlord Tower" was the 2026-11-07 name | chronicle 2026-11-08; docs/lore/README.md §4       | yes  |
| the Gristmill, the Marrow, the Ossuary, the Wicked Loom, the lab                      | the hub (core): the names that were options, and "the lab", brand.md's word.                                           | docs/lore/README.md §4, open question 1            | yes  |
| a watchpost, the watchposts, the lookouts                                            | a glance slot and the glance view in it (`docs/design/desktop-scene.md` §2, §5)                                        | chronicle 2026-11-08                               | yes  |
| the foot of the tower, the tower's face                                              | the gate: the scene's anchored entrance (`docs/design/desktop-scene.md` §2); "gate", "orb", "belt" are system terms    | chronicle 2026-11-08                               | no   |
| Silas at his bench, the AND/OR/IF-THEN bench, the relays, the truth tables           | the gate's idle art (Design); no system term                                                                            | chronicle 2026-11-08                               | no   |
| the fragment vault, memory fragments                                                 | memory, the timeline and the catalog (#150, #105, #106)                                                                | docs/lore/README.md §4                             | yes  |
| the mill-stones                                                                      | automations, nudges, portal masters, proposals and Silas's rules                                                       | docs/lore/README.md §4                             | yes  |
| the bench                                                                            | where hauls become insights and experiments: the assistant's own reasoning, no code object                             | brand.md                                           | yes  |
| a ring, the portal rings                                                             | a portal (a plugin with its widgets, data, actions and portal master)                                                  | AGENTS.md Terms                                    | no   |
| the Board                                                                            | the GitHub Project, the milestones and the issues                                                                      | docs/lore/README.md §4                             | no   |
| a summons                                                                            | an issue                                                                                                               | docs/lore/README.md §7                             | yes  |
| an act                                                                               | a milestone (a lore title on top of its code: proposed, open question 5)                                               | docs/lore/README.md §4                             | no   |
| a haul, hauling, farming, harvesting                                                 | a portal's data, events and signals reaching core                                                                      | brand.md; docs/lore/README.md §6                   | yes  |
| a contraption                                                                        | an automation: trigger → conditions → actions, run by core with no AI (#109)                                           | brand.md; AGENTS.md Terms                          | yes  |
| an experiment                                                                        | a proposal: a change Silas suggests, waiting in the inbox for the owner's OK (#148)                                    | brand.md; AGENTS.md Terms                          | yes  |
| the doors                                                                            | doors: Telegram, web chat, MCP, the screens                                                                            | AGENTS.md Terms                                    | no   |
| the mirror split, translucent copies, translucent copy                               | the copies ("children") are, in the repo's work, child agents a lead starts; in the product, not designed (draft Mirroring) | docs/lore/README.md §5; Project draft "Mirroring"  | yes  |
| the walkie-talkie                                                                    | messages between a running child and its lead; in the product, a mid-turn report from an errand (not designed)        | docs/lore/README.md §5                             | yes  |
| a copy fades                                                                         | the child finishes and its worktree is cleaned up                                                                      | docs/lore/README.md §5                             | no   |
| imaginary friends, helper agents                                                     | cheap helper calls or agents inside the one brain; needs an ADR before anything is built                               | Project drafts "Imaginary friends", "Helper agents" | yes  |
| the AI psychosis                                                                     | the product's origin story; no system term                                                                             | brand.md, README.md                                | no   |
| sparks, jars, wires                                                                  | flavour only; no system term                                                                                           | brand.md                                           | no   |

## The boundary, in five rules

1. **A title is always plain.** The engineering terms, nothing from the story.
2. **One Lore line per issue, and only one.** Right under "Part of the … milestone.", as `**Lore:** _one or two sentences, then the chronicle date in brackets_`. It says where the work came from. It is never a requirement: an agent builds from the sections below it and may ignore the line.
3. **The spec stays plain.** Why, What exists today, Scope, Done when and Depends on use the terms in AGENTS.md. No word from a `Scan: yes` row.
4. **Design is where the lore is the subject.** Art, themes, brand, the README and marketing issues (Area Design, or the label `lore`) may describe the story in Scope, because the story is what gets built. They still name the system term each lore word decorates, and link the chronicle entry.
5. **Plain in the product.** UI copy, errors, CLI output, logs, setup, money, health and anything urgent follow `docs/brand.md` ("Where to keep it plain"). An issue about those says so in its Boundaries.

## Writing a Lore line

- From the owner's words, in one or two sentences, in the story's voice. No personal details: the owner is "the Patron" in the story and "the owner" everywhere else.
- Name the chronicle entry it comes from: `(chronicle 2026-11-06)`. If the lore isn't in the chronicle yet, it goes there first (`docs/lore/README.md` §8, rule 7).
- Example: `**Lore:** _The mirror split. A copy runs into a ring Silas is not in, and comes home with its haul. (chronicle 2026-11-06)_`

## Milestones and the Project

- A milestone's title keeps its code and plain name (`O5 · Silas the coach`). A lore title on top ("an act") is open question 5 in `docs/lore/README.md`; until the owner answers, add none.
- Draft items in the Project are where unapproved lore lives (Version v1.1 or Later, Status Needs Benny). Their bodies may be pure story. They become issues only after the owner says yes, through the lore-to-engineering steps.
- The label `lore` means the lore is the issue's subject (art, brand, docs/lore), not merely its origin. Origin is the Lore line.
