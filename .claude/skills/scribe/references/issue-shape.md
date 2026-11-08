# The shape of an issue an agent can build from

Every issue is read by an agent that has never seen the conversation it came from, and by the owner weeks later. It is the whole brief. The templates in `.github/ISSUE_TEMPLATE/` give the headings; this page says what goes under them. #145, #148 and #159 are good examples to read first (`gh api repos/benburw3ll/silas-portals/issues/145 --jq .body`).

## The title

- Plain, one line, under 80 characters, the outcome in the owner's words: "Nudges with a ladder, quiet hours and a budget", not "feat(core): nudge engine". No lore words.
- A prefix only for the kinds that need one: `ADR: …`, `Later: …`, `Security review: …`, `Review: …`.

## The first lines

```
Part of the **O5 · Silas the coach** milestone.
**Lore:** _One or two sentences from the story. (chronicle 2026-11-06)_
```

`file.mjs` writes the first line from the front matter, and the Lore line when one is given. The Lore line is optional, flavour only, and the only place for story words (the lorekeeper's `references/lore-map.md`).

## Why

Two to five sentences: what changes for the owner, and why now (what it unblocks, what it protects). No implementation here.

## What exists today

The part most issues get wrong, and the part that saves a builder an hour. Every claim is checked against the code before it is written, with a path, and a function or symbol name:

- `apps/core/src/assistant/loop.ts`: `runTurn()` runs one tool loop per message; the tool calls of one round run together (`Promise.all`).
- The table, the setting, the command or the event the work builds on, and the pattern to follow ("`AlertsCard` in `AssistantPage.tsx` is the pattern").
- The ADRs that bind it, by number.

Verify with Explore subagents or `grep`; never from memory. A stale "What exists" is a wrong brief.

## Scope

Bullets, grouped by part (core, SDK, hub, Telegram, docs), each saying what to build and how it behaves, in the system's terms. Name the files to add or change. Name the public contracts (action, event, job names, settings keys, endpoints, CLI commands) exactly, because once merged they need aliases to rename. End with **Boundaries**: what is out, what must not weaken (no AI at run time, nothing on by default, nothing changes without the owner's OK, logs hold ids and counts only).

## Done when

Checkable boxes, each a result a reviewer can see: a test that proves it with a fake clock, a command that prints something, a page that shows something. Include:

- `- [ ] Tests use synthetic data only`
- `- [ ] \`pnpm check\` passes`

A builder ticks these when the PR merges, so they must be true-or-false, not "works well".

## Depends on, Refs

- A small, independent, well-specified one-off may carry `codex-safe` (advisory; AGENTS.md, "Codex one-offs"). The Agent stays Claude.
- `**Depends on:** #143, #86` lists the issues that must merge first. Write `**Depends on:** nothing` when that is true, so the audit can tell "none" from "forgot".
- `**Refs:** ADR-0015, #109` lists what to read.
- A dependency with a later build order than the issue is a planning mistake: the audit reports it; move one of them.

## Bugs

The bug template: **What happened**, **What should have happened**, **Steps**, **Where**, **Version or commit**, **Logs** with personal values removed. Label `bug`; a milestone is optional. Bugs from real use are the honest source of Codex one-offs: when one passes the seven rules in AGENTS.md ("Codex one-offs"), add a **For Codex** section (scope, files, done criteria), the label `codex` and Agent Codex, and only the owner does that.

## Public, and the owner's

- The repo is public. Issues say "the owner", never a name, and carry no health, money, habit, machine, account or chat detail. Examples the owner gives from their own life never go in; use obviously invented ones (`Example Portal`, `Habit A`).
- No `C:\Users\…`, no time zone, no secret values. `file.mjs` refuses these.

## Filing it

1. Write the draft as a markdown file (front matter, then the body) in the scratchpad. A set of drafts that depend on each other: give each an `id:` and write `**Depends on:** @that-id`; one run files them in the order given and fills the numbers in.
2. `node .claude/skills/scribe/scripts/file.mjs <draft.md>... --dry-run` and fix every error.
3. `node .claude/skills/scribe/scripts/file.mjs <draft.md>...` files them, puts each in the Project with Area, Version, Agent, Status and Build order set, and prints the URLs.
4. If the issue changes what another issue says (its scope, its dependencies), comment there in one line.
