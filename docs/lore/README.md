# The lore of Silas Portals

> Canon draft, written 2026-11-06 from the owner's brain dump. The lore is the story layer over the real work. Where this file and [AGENTS.md](../../AGENTS.md) disagree on a real term, AGENTS.md wins. Where they disagree on a story detail, this file wins until the owner changes it. New lore goes in the [chronicle](chronicle.md) first.

## 1. What this is

Silas Portals is a personal project, built for fun, and it is meant to be strange. The owner wants its development to be a mythology: the Board, the issues, the agents and the planning all live inside one story, and new issues come from new myth. The myth is part of the point of the project, not a coat of paint on top of it.

The product still has to work. Its public voice stays in [brand.md](../brand.md), and the terms in AGENTS.md ("Terms") stay plain in docs, PRs and code.

## 2. The myth in one paragraph

Silas is a small, looney, logic-mad goblin who lives in the walls of his own Gristmill, the brain hub where memory fragments are ground down and where all of his logic is wired together. He is one mind, but when a job is too big for one pair of hands he splits into translucent copies of himself and sends them through the portal rings. A crew of other creatures, a different species from Silas, builds the portals: a Scribe who writes the summons, a Hexwright who wires the logic, an Inkmourner who designs every visual, and a Stonebinder who does the labour. The Patron, the owner, brings the idea and directs the whole crew.

## 3. The cast

| Character           | Role in the myth                                                                                                                | Real-world role                                                                                                    | Status                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| **Silas**           | The goblin. One brain, a mad scientist who darts through the rings and wires what he finds together.                            | The assistant, the one brain of the product (see [brand.md](../brand.md) and ADR-0022).                            | Fixed                              |
| **The Patron**      | The owner. Brings the ideas, plans the work, directs the crew, says yes or no to every experiment.                              | The owner and director. Reviews at the end of each milestone. Only the owner changes caps and switches portals on. | Fixed; "Patron" is a working title |
| **The Scribe**      | The product manager. Turns the Patron's brain dumps and the roadmap into summons (issues), keeps the Board in order.            | Writes issues with the templates in `.github/ISSUE_TEMPLATE/`, sets milestones and `area:` labels.                 | Working name                       |
| **The Hexwright**   | The backend logic nerd. Lives in the Gristmill's mill-room and wires the logic, the rules and the tests together.               | Owns `apps/core` and `packages/sdk`, the plugin logic, automations and `pnpm check` passing.                       | Working name                       |
| **The Inkmourner**  | The gothic artist. Designs every visual aspect: the rings, the widgets, the themes, the brand's pictures.                       | Owns `apps/ui`, `packages/ui`, `docs/readme` art and the artistic themes (milestone O8, #89).                      | Working name                       |
| **The Stonebinder** | The tradesman. Builds the portals and the Gristmill itself, lays the stones, keeps the scaffolding up, makes the installs safe. | Owns `apps/desktop`, `scripts/`, the installer steps, CI and the release work (`docs/install.md`).                 | Working name                       |

**The helpers are not goblins.** The Scribe, the Hexwright, the Inkmourner and the Stonebinder belong to a different, made-up species. Working name: **Hushkin**, small, quiet, and busy. Their look, their size and their manners are for the Inkmourner to decide. Silas is the only goblin on the Board.

Each helper is an agent (or a skill that calls one) that works on GitHub under the rules in AGENTS.md. The myth gives each one a face; it never gives any of them extra permissions.

## 4. The places

### The Gristmill (the brain hub)

The brain hub is the Gristmill: the factory where Silas stores the memory fragments he has hauled back, and where all the logic is ground together into something that runs. It is the lab "in the walls of the hub" from [brand.md](../brand.md), now with a machine in it.

Inside the Gristmill there are three rooms:

- **The fragment vault:** memory. Everything Silas keeps long term, per portal, which the owner can see and edit (Terms: Memory, Timeline, Catalog).
- **The mill-stones:** logic. Automations, nudges, portal masters, proposals and rules are ground into shape here (Terms: Automation, Nudge, Proposal, Silas's rules).
- **The bench:** where Silas wires hauls together into insights and experiments.

Real-world home: `apps/core`, the headless core that owns all behaviour and data.

**Name for the brain hub: the Overlord Watchtower** (the owner's call of 2026-11-08, which replaced "Overlord Tower" from 2026-11-07; see the [chronicle](chronicle.md)). It is the story name only; "hub" stays the system term. These were the options, in the owner's words the "something cooler" the brain hub needs:

1. **The Gristmill** (recommended): an evil factory that grinds fragments into logic. Works as a mill, a factory and a grudge.
2. **The Marrow:** where memory is made and kept. Quiet, bony, a little disgusting.
3. **The Ossuary:** a store of old fragments. Gothic, very still.
4. **The Wicked Loom:** logic is woven here. Good for the Hexwright, less good for the fragments.

The docs say "the hub (core)" and the story says "the Overlord Watchtower". The three rooms above keep their names for now; whether the Gristmill is a room inside the tower is open (section 10).

**The tower's face on the desktop** (chronicle 2026-11-08): the gate at the foot of the tower is the desktop's anchor, bottom left and modest; the rings hang around it as orbs, the equipped ones in reach and the rest in the tower's collection; the watchposts above the gate are the few lookouts whose views the Patron chooses; and through the gate lie the tower's rooms, the hub's pages. The plain spec, with the system's terms (scene, gate, belt, orb, collection, glance slot, focus view, entry), is [docs/design/desktop-scene.md](../design/desktop-scene.md); the outcome is O12.

### The rings (portals)

Each portal is a ring set in the walls. It opens onto one part of the owner's life: the lights, the doorbell, meals, weight, gratitude, usage. Real term: **portal**, a plugin with its widgets, data, actions and portal master. Each ring has a charter, the portal master, which says what the portal knows, wants, watches, nudges, may do and learns (Terms: Portal master).

### The Board

The Board is the GitHub side of the myth: the milestones and the project board where the summons (issues) are posted. Each milestone is one act of the story. The real codes stay (N1, O2, and so on), and a milestone may carry a lore title on top: for example "N4 · The door fits a phone" is already plain, and a future act can have a title such as "The Mirror Split". Proposed, not yet decided (see the open questions).

### The doors

The ways the owner calls Silas: Telegram, web chat, MCP and the screens. In the myth they are the doors of the Gristmill. Real term: **door** (Terms).

## 5. Silas and his copies: the mirror split

Silas can split into **translucent copies** of himself. The owner calls them his children and his AI agents. They are the same mind, thinner and shorter-lived.

The rules of the split:

1. **A copy runs one errand.** It goes through a ring that Silas is not in, does the job, and comes back to the Gristmill with the result.
2. **A copy is never Silas.** It cannot change Silas's rules, set the caps, or merge to `main`. The hard rules in AGENTS.md bind every copy.
3. **Copies can talk while they are in a ring.** For now they run in and out and report only when they return. Later, a copy inside a portal can talk to the Gristmill through a walkie-talkie.
4. **Copies fade.** A copy ends when its errand ends: the work is a PR, or a report. The Gristmill absorbs the result, and the copy's translucence is a reminder that it is temporary.
5. **Splitting costs.** Every copy spends the crew's budget. The lead keeps the count and says so when a split would be wasteful.

Mapping to the real system:

| In the myth             | In the system                                                                                                                     |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Silas splits            | The lead session starts child agents (subagents or sessions) for independent pieces of work.                                      |
| A copy runs into a ring | The child works in its own git worktree, on one branch, for one issue.                                                            |
| A copy reports back     | The child opens one PR for its whole batch (a `Closes #n` line per issue) and reports its result to the lead.                     |
| The walkie-talkie       | Messages between a running child and its lead (for example `SendMessage`). Not yet used live; the first step is report-on-return. |
| A copy fades            | The child finishes, and its worktree is cleaned up.                                                                               |

## 6. Farming the portals

The owner's words: Silas goes into the portals and farms them.

**Open.** The myth can mean two things, and the system needs one:

- **Farming as building:** the crew builds the portals, and Silas goes in to inspect and harvest the results.
- **Farming as hauling:** Silas visits a ring and brings back its fragments, the data, events and signals that brand.md calls hauls.

The second reading matches [brand.md](../brand.md) most closely, so it is the working assumption until the Patron says otherwise.

## 7. The workers and the Board: self-developing on GitHub

The crew develops the product on GitHub the way the project already does:

- **The Scribe writes the summons.** Each summons follows the templates in `.github/ISSUE_TEMPLATE/`, in the milestone it belongs to, with the usual `area:` labels. Its title is plain (Terms); its body carries one **lore line** that says where the work came from.
- **The helpers pick summons.** One batch of summons, one branch, one PR, as in AGENTS.md ("Workflow"). Each PR has a `Closes #<n>` line for every summons it answers and merges once `pnpm check` is green (AGENTS.md, "Merging").
- **The Patron reviews at the end of each milestone,** not on every PR, unless a PR touches a rule in AGENTS.md or a decision that needs an ADR.
- **Skills and automation do the repeated work.** `fable-automatic-worker` already runs the Board for unattended work, and three skills do the Scribe's desk work: `scribe` (a user-level skill, set up for this repo in `.claude/board.json` and `.claude/scribe.md`) keeps the Board and files summons, `lorekeeper` turns new lore into summons, and `assayer` tests what the Board claims against what really merged and what the Patron has used. More skills and agents (a Hexwright skill, an Inkmourner skill, a Stonebinder skill) are planned, each reading this file and AGENTS.md first.
- **New lore becomes a summons only after it is in the chronicle.** The chronicle is the source; the issues are the output.

Lore labels and format (settled 2026-11-07 with the `scribe` skill):

- A summons body carries one **Lore:** line under its milestone line, saying which chronicle entry the work came from. The title stays plain, and the sections below use the real terms: the line is flavour, never a requirement, and a builder may ignore it.
- The `lore` label marks a summons whose subject is the lore itself: art, themes, brand, the README, these pages. Only there, and in the Project's Design area, may the scope be written in the story, with the real term beside each lore word.
- The dictionary and the rules are in `.claude/skills/lorekeeper/references/lore-map.md`, and the Scribe's audit reports lore words that stray into a spec.

Example, to show the shape only:

> **Title:** `A child agent can report back to its lead`
>
> **Lore:** _The mirror split. A copy runs into a ring and comes home with its result. (chronicle 2026-11-06)_
>
> **Why / what exists / scope / done / depends on:** as the template asks.

## 8. Rules of the myth

1. **Lore decorates; it never renames.** Code identifiers, public contracts (action, event and job names), settings keys, tables and the product name stay plain. Brand.md's "Don't" list applies in full.
2. **Issues and this file are public.** No personal details, no names beyond what is already public, no examples the owner gives in private (see the project's memory rules). The owner is "the Patron" in the myth and "the owner" everywhere else.
3. **Silas still asks first.** Nothing changes without the owner's yes. The lore may not add permissions, and no copy acts behind the owner's back.
4. **The hard rules bind every copy and helper.** No commits to `main`, no committed `data/`, `secrets/` or `archive/`, no raised AI caps (ADR-0023), no personal values in code.
5. **Strange in the Board and the docs; plain in the product.** Product UI, error messages, CLI output, log lines and setup steps follow brand.md's "Where to keep it plain": money, health, urgent things and warnings are always plain.
6. **Health, money and real people stay out of the myth.** The lore takes its images from the lab, not from anyone's body, bank or relationships.
7. **Canon is the chronicle.** A piece of lore counts once it is dated in [chronicle.md](chronicle.md).

## 9. The raw brain dump (2026-11-06)

Kept close to the owner's words, so the Scribe can read the source before it writes anything:

- Silas should have friends. They may be a different species from him: not a goblin, maybe a made-up creature. They all work for Silas, developing his portals.
- He has a product manager, a backend logic nerd coder, a gothic artist who designs every visual aspect, and a tradesman who does all the labour of building the portals and the brain hub.
- The brain hub should be something cooler: it is their evil factory, where they store memory fragments. There is more than memory there. It is also where all the logic goes together.
- Silas goes to the portals and farms them.
- Mirror split: Silas splits into translucent versions of himself, his child AI agents. They can run into portals he is not in, and eventually talk through walkie-talkies while they are in a portal. For now, they run in and out to the main hub.
- The workers self-develop on GitHub, as the project already does. Many skills and agents will automate it.
- The owner is the idea person, the planner and the director of all of it.
- The issues on the Board are built from these myths, and new myths come as the project develops. That is a point of the project.
- It is a personal, fun project, so it can be very, very strange.

## 10. Open questions for the Patron

1. **The Gristmill under the new name:** now that the hub's story name is the Overlord Watchtower, is the Gristmill a room inside it, the old name, or gone?
2. **The species:** keep "Hushkin" as the placeholder, or name the species and its look now?
3. **The helpers' names:** keep the working names (Scribe, Hexwright, Inkmourner, Stonebinder), or rename them?
4. **Farming:** building, or hauling (see section 6)?
5. **Acts:** should milestones carry lore titles on top of their codes, such as "The Mirror Split"?
6. **Brand origin:** answered on 2026-11-20 ([chronicle](chronicle.md)): no. The public story never says how Silas appeared; it keeps the goblin, the workshop in the walls and the voice.

## 11. Related

- [brand.md](../brand.md): the product's public story, tone and voice.
- [chronicle.md](chronicle.md): dated lore entries, newest last.
- [AGENTS.md](../../AGENTS.md): terms, hard rules and workflow. These always win over the myth.
