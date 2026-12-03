# 0085. A big portal loads its everyday tools; the rest are found by search

- Status: Accepted (2026-12-03, in the pull request that builds it)
- Date: 2026-12-03
- Deciders: the owner (#1176: "i want my portals to get much bigger than this"); drafted by Claude
- Amends: [0058](0058-silas-tools-stay-bounded.md) decision 2 as [0063](0063-every-portal-in-reach.md) left it, and [0060](0060-portals-have-no-tool-cap.md) decision 4. The rest of all three stands.
- Amended in part by: [0086](0086-timeline-by-the-day.md) (decision 3: Silas's four query tools go deferred on a turn that searches, unless the message reads as a pattern question)

## Context

ADR-0060 took the cap off a portal's size and left one cost standing: a turn that loads a portal loads every tool it has. To-do has 43 tools, 35,100 characters, on every turn that names it, hints at it or follows one that did; picking the right tool gets worse past 30 to 50 loaded tools. A portal is loaded whole or deferred whole (ADR-0058 decision 1, ADR-0063), so a portal can only grow freely once its own tools load on demand too.

Since ADR-0063 every turn that loads some portals already sends the search tool, with every other portal deferred behind it. Deferring part of a loaded portal uses that same search and adds nothing new to a turn.

## Decision

1. **One limit: `PORTAL_LOADED_TOOLS`, 20.** A portal a turn loads, however it was picked, that offers the turn more tools than the limit loads only some of them in full. The rest are sent deferred behind the same search tool (ADR-0058 decision 1), in the contract's order. A portal that offers the turn the limit or fewer loads whole, as before. "Offers" is what the turn would have loaded: after `may`, the class switches and a turn's reads-only rule.
2. **`everyday: true` says which.** It is a new optional option of an action, beside `mutates` and `outside`. Past the limit a portal loads the tools it marked, in contract order, and at most the limit of them. A portal that marked none of the tools the turn offers loads the first `PORTAL_LOADED_TOOLS` of them in contract order, so no portal has to change to keep working, the owner's own plugins included. `pnpm check` refuses a portal that marks more than the limit.
3. **Only where the turn can search.** Where tool search is off (ADR-0058 decision 4's fallback) a loaded portal still loads whole. Core's own tools are never deferred.
4. **The prompt names what is deferred.** The portal's line lists its loaded tools, then "more found by search:" and the names of the deferred ones, the first 40 and then a count. One sentence tells Silas to search for one by its name before saying it can't.
5. **A found tool runs through the same path as any other** (ADR-0058 decision 3): `may`, the holds, plans and the host's own check. The mark changes what the model sees first, never what a call may do. It is not a permission and not a risk class.
6. **To-do marks 20:** the board and what is next, the days, the areas, adding one or many, changing, done and reopening, planning and settling a day, skipping, removing, the shopping list's read, add and bought, and the timer's start, stop, pause and resume. Deferred: patterns, history, the review, notes, shop prices, taking a line off the shopping list, areas' and rooms' set-up, suggestions, room photos, breaks and extending a timer, closing the day, settings, and To-do's own remember and forget. They are chosen by what an ordinary day asks for: the installed app's recent turns are too few to choose by count.
7. **The reservation is unchanged** (ADR-0058 decision 7). A turn that deferred nothing before and loads a big portal now sends the search tool, so it is reserved with the same estimate as every other deferring turn.
8. **`cli assistant tools` prints what a big portal loads in full,** and the tests bound the largest list a turn can load in full (core's tools and `MAX_PORTALS` portals at the limit, one of them a made-up portal of 200 tools) against `ALL_TOOLS_CHARS`.

## Consequences

- A To-do turn loads 17,100 of To-do's 35,100 characters: about 4,500 tokens fewer on every such turn.
- A To-do ask outside the 20 (a room's photos, an area's set-up, the review) costs one search inside the same model call. The real-model eval has scenarios for a write and a read that need one.
- No other portal changes today: the next largest are Amazon (19), People (15) and Meal (14).
- A portal that grows past 20 with nothing marked keeps working with its first 20; its author should mark the everyday ones.
- The loaded set is fixed in code, so the cached prefix of a portal's turns does not move with use.

## Alternatives considered

- **A limit of 12, as #1176 first proposed.** Amazon, People and Meal would each lose tools by contract order, Amazon's confirm among them, until someone marked theirs, for one to two thousand tokens a turn each. To-do's own everyday list would lose the timer or the shopping list, and each everyday ask outside it pays a search. Lowering the limit later means marking those portals first.
- **Choose by how often each tool is called.** The loaded set would differ by home and move over time: the cached prefix moves with it and no test can pin it.
- **Defer a named big portal whole.** Every To-do turn would pay a search, the everyday ones too.
- **Merge To-do's tools into fewer, wider ones** (this issue's first form): contract names change and one tool's schema carries several jobs.
