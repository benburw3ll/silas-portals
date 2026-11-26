# 0065. Every Silas turn is kept, apart from chat memory

- Status: Accepted (2026-11-25, in the pull request that builds it)
- Date: 2026-11-25
- Deciders: the owner (#1199); drafted by Claude
- Amends: nothing. [0011](0011-assistant-and-telegram-in-core.md) (chat memory is text only) stands.

## Context

To fix Silas, the owner asks a Claude Code session to read the chats. Chat memory (ADR-0011) keeps only each chat's last few turns, and a turn's log line has no words and is gone after 14 days, so nothing shows a pattern over weeks: questions Silas misreads, tools that fail, turns that time out. The owner asked for the whole history, kept in the home's database (2026-11-25).

## Decision

1. **A record of every turn,** `assistant_turns`, one row per turn on every door: the owner's words, the answer as the door got it (core's own lines included), how it stopped, the portals, models and rounds, what ran and what was held, the plan it joined, the cost and the time. A turn that throws before a tool ran is kept with stop `error` and no answer.
2. **Apart from chat memory.** Chat memory still trims to `memoryTurns` and is what Claude reads; the record is never sent to Claude, never read into a prompt, and chat memory does not read it yet.
3. **Never pruned.** Only `cli assistant turns forget --before <day> | --all` deletes rows. /reset and "New chat" forget chat memory, not the record. Backups carry it like every other table (about 1 KB a turn).
4. **Gists, not inputs.** A tool's input is kept as a gist (`inputGist`): its top-level keys with numbers, booleans and single words up to 24 characters, `…` for any other text, `[n]` for a list, at most 80 characters.
5. **The words stay in the database.** Never in a log, a route, an event or a prompt: logs hold ids, counts and error names. No AI call, no HTTP route and no hub page reads it; the CLI prints it to the terminal that asked. The AI caps and the AI service are untouched.
6. **Keeping never changes an answer.** A failed write logs the error's name and the owner gets the answer as ever.

## Consequences

- "Read my Silas chats and fix it" is one read: `cli assistant turns --since 7d`.
- The database grows by about 1 KB a turn, a few MB a year at the owner's pace; the doctor's table sizes (#1150) show it.
- Later work (#1029, the brain's own check-up) builds on this table instead of a second copy.
