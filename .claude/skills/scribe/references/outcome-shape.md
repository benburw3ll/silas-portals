# Adding or changing an outcome

An outcome is a GitHub milestone whose issues are its work list. Four places describe it, and they must agree; the audit checks the first three.

| Place                                   | What it holds                                                                                                                                            |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The milestone                           | Title `O12 · Plain name` (or `N5 · …` for a next-up lane step). Description: one paragraph of why, then **Done when:** one sentence the owner can check. |
| `docs/ARCHITECTURE.md`, "Roadmap"       | One row: code and name, the outcome in one line, its Status (Planned, Started, In progress, Done <date>, Later, Parked). The table's order is the build order. |
| The Project                             | Every issue in it has Area, Version, Agent, Status and the milestone's Build order.                                                                       |
| `AGENTS.md`, "Picking work"             | The Build order line in the table's order ("O1 = 1, N1–N6 = 2–7, O2–O4 = 8–10, O12 = 11, …": a range only where the codes run on too) when the numbering changes. |

## Steps for a new outcome

1. **Is it one?** An outcome is a few issues that together change what the owner can do, with a "done when" the owner can check by using it. One issue is not an outcome; it joins an existing milestone. A story idea that isn't designed is a draft item, not a milestone.
2. **Where does it go?** Place it in the order by what it depends on and what it protects (data and money first), after the lane and the outcomes already started. Appending at the end keeps every existing Build order; inserting in the middle renumbers everything after it (the audit will list every issue to move, and `audit.mjs --fix` moves them).
3. **The milestone:** `gh api -X POST repos/benburw3ll/silas-portals/milestones -f title="O12 · Plain name" -f description="…"`.
4. **The Roadmap row:** add it to the table in `docs/ARCHITECTURE.md`, in its place, with Status Planned. Say in the paragraph below the table where it runs (after what, beside what). Update the Build order line in `AGENTS.md` if the numbering changed. The change rides in the session's one PR (AGENTS.md, "Docs and chores ride along"): the outcome's next batch PR, or one planning PR for the whole session with a commit per change, never a PR of its own.
5. **The issues:** shaped as `issue-shape.md` says, filed with `file.mjs`, each with the milestone, so they get the Build order.
6. **The owner's README** (`benburw3ll/benburw3ll`) draws the outcomes from the milestones every three hours: a new milestone appears there by itself; nothing to do.
7. **Lore:** if the outcome came from the chronicle, every issue carries the Lore line; the milestone's description stays plain unless the owner has answered open question 5 (acts).

## When an outcome finishes

- Its last issue merges and the owner has used it (an outcome is done when used, not when its PRs merged: the 2026-11-06 review).
- The Roadmap row says `Done <date>`. Closing the milestone is the owner's call (two "done" milestones are still open on purpose); the audit lists them under Decide.

## Versions

The Version is derived from public data, so the Project, the audit and the owner's profile README (which can't read the private Project) always agree. `lib.mjs` `versionOf` is the rule; `audit.mjs --fix` puts a hand-set Version back.

- **The milestone title carries the version.** No suffix means v1: the candidate the owner tests, and what may be fixed during the testing week (N1–N5, O1–O4). `(v1.1)` is the next board, which starts after the testing week (O5, O6). `(later)` and `(parked)` are Later (O7–O11).
- **A label can push an issue later, never earlier.** `later` means "in its outcome, but after v1": the issue is v1.1 and doesn't hold its outcome's "done when" open. `parked` means Later. A `later` issue in a `(v1.1)` milestone is v1.1; in a `(later)` milestone it is Later.
- **To move an issue, move it:** change its milestone or its label. Setting the Version field by hand is undone by the next audit.
- **Drafts** keep the Version the front matter gives (v1.1 by default): they are ideas, not work.
- The roadmap table's milestone cell repeats the suffix (`O5 Silas the coach (v1.1)`); the audit reports a row that disagrees with the title.
