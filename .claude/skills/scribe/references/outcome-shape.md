# Adding or changing an outcome

An outcome is a GitHub milestone whose issues are its work list. Four places describe it, and they must agree; the audit checks the first three.

| Place                                   | What it holds                                                                                                                                            |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The milestone                           | Title `O12 · Plain name` (or `N5 · …` for a next-up lane step). Description: one paragraph of why, then **Done when:** one sentence the owner can check. |
| `docs/ARCHITECTURE.md`, "Roadmap"       | One row: code and name, the outcome in one line, its Status (Planned, Started, In progress, Done <date>, Later, Parked). The table's order is the build order. |
| The Project                             | Every issue in it has Area, Version, Agent, Status and the milestone's Build order.                                                                       |
| `AGENTS.md`, "Picking work"             | The Build order line ("O1 = 1, N1–N4 = 2–5, O2–O11 = 6–15") when the numbering changes.                                                                 |

## Steps for a new outcome

1. **Is it one?** An outcome is a few issues that together change what the owner can do, with a "done when" the owner can check by using it. One issue is not an outcome; it joins an existing milestone. A story idea that isn't designed is a draft item, not a milestone.
2. **Where does it go?** Place it in the order by what it depends on and what it protects (data and money first), after the lane and the outcomes already started. Appending at the end keeps every existing Build order; inserting in the middle renumbers everything after it (the audit will list every issue to move, and `audit.mjs --fix` moves them).
3. **The milestone:** `gh api -X POST repos/benburw3ll/silas-portals/milestones -f title="O12 · Plain name" -f description="…"`.
4. **The Roadmap row:** add it to the table in `docs/ARCHITECTURE.md`, in its place, with Status Planned. Say in the paragraph below the table where it runs (after what, beside what). Update the Build order line in `AGENTS.md` if the numbering changed. This is a docs PR.
5. **The issues:** shaped as `issue-shape.md` says, filed with `file.mjs`, each with the milestone, so they get the Build order.
6. **The owner's README** (`benburw3ll/benburw3ll`) draws the outcomes from the milestones every three hours: a new milestone appears there by itself; nothing to do.
7. **Lore:** if the outcome came from the chronicle, every issue carries the Lore line; the milestone's description stays plain unless the owner has answered open question 5 (acts).

## When an outcome finishes

- Its last issue merges and the owner has used it (an outcome is done when used, not when its PRs merged: the 2026-11-06 review).
- The Roadmap row says `Done <date>`. Closing the milestone is the owner's call (two "done" milestones are still open on purpose); the audit lists them under Decide.

## Versions

- v1 is everything on today's roadmap (O1–O11 and N1–N4). v1.1 is the next board, drafts until the owner approves them. Later is lore and ideas with no design.
- A `later` label means "in its outcome, but after the rest of it"; it is not the Version Later. Whether `later` issues move to Version Later is the owner's open question 7 from the review.
