# A findings run

The owner uses the app, gathers what they saw, and hands it to the scribe in one prompt. This page is the run's shape, so the prompt can be short: one block per finding, and "run a findings run" at the top. The first one was the testing week of 2026-11-07 (N6 and #356 to #364 came out of it).

## What the owner writes

One block per finding, in their own words:

- **What I saw**, and **where** (which widget, page or Telegram command).
- **What I expected.**
- **Out of scope**, if anything.
- A screenshot's file name, or a mockup's. Images stay in the owner's folders; an issue names a file by its name only, never a path.
- One line on how exact a mockup is: "the direction" (the words, anatomy and tones hold; the rest is the builder's) or "exact".

## What the scribe does, in order

1. **Read first:** `AGENTS.md` ("Terms", "Workflow"), this skill, `references/issue-shape.md`, the design page the finding points at (`docs/design/v1-screens.md` for anything on a screen). Then `audit.mjs --brief` and `pulse.mjs` for where the board stands. Memory notes are background, not sources.
2. **Look:** open every image with the Read tool before writing anything.
3. **Facts, not files:** `facts.mjs <plugin-id | path>` for each thing a finding touches. Open a file only for the lines the scope will depend on (a contract's output, the component a row is built from).
4. **Sort each finding:** a bug (the bug template, label `bug`, no milestone), a small change to an open issue (comment there, one line), a new issue, or an outcome (more than one issue, a "done when" the owner can check by using it: `outcome.mjs new`). Check `board.mjs` and `gh issue list --search` first so nothing is filed twice. Bugs from use come first in the order.
5. **Plan, in one message:** every issue (title, milestone, Area, labels, Version, Depends on, one line of why), what goes on an existing issue, the `Decide:` drafts, and what is left out and why. Then file without waiting, unless a finding is ambiguous enough that filing would be guessing: that becomes a `Decide:` draft with Status Needs Benny.
6. **File:** one draft file per issue, then one `file.mjs <a.md> <b.md> … --dry-run`, then the same without `--dry-run`. Every draft of a run is checked together and filed in the order given, so put the numbers of earlier ones in later ones' "Depends on" only when the earlier ones are already filed; otherwise file in two runs.
7. **Close out:** `audit.mjs`, then `audit.mjs --fix`, the Write list's v1 items, and one short list: filed (numbers and titles), changed on the board, waiting on the owner.

## What the run never does

- Decide for the owner: close a milestone, move an issue to Codex, pick a lore name, raise a cap.
- Put the owner's examples, paths, health or money numbers in an issue. Invented examples only; treat the repo as public.
- Touch other sessions' worktrees or `codex/` branches.
- Stop to ask, except for the ambiguous cases above.
