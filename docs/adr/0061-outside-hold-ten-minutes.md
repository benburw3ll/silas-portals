# 0061. The hold after an outside turn lasts ten minutes

- Status: Accepted (2026-11-24, in the pull request that builds it)
- Date: 2026-11-24
- Deciders: the owner (#1181); drafted by Claude
- Amended in part by: [0080](0080-a-cart-ask-confirms.md) (a new cart ask inside the ten minutes is still a cart ask)
- Amends: [0059](0059-outside-content-is-data.md) decision 6, and decision 7 with it. The rest of 0059 stands.

## Context

ADR-0059 decision 6 held a typed message's unnamed changes "while an outside turn is still in chat memory". Chat memory keeps the last six turns however old they are, so one question about an outside portal's orders held every typed weigh-in and tick for more than a day (#1181). The guard is for the follow-up to an outside turn: the next message or two, when the owner may answer what the outside text said.

## Decision

1. A typed message follows an outside turn when the chat's memory keeps one stamped under `RECENT_MS` (ten minutes, the follow-up window `select.ts` uses everywhere) before it, plus the longest a turn may run (`limits.turnSeconds`): the turn is stamped when it starts, so the owner always has ten minutes after its answer. Only then does 0059 decision 6 apply: the first change must be named too.
2. Past ten minutes a typed message behaves as ADR-0056 says, though the outside turn is still in memory.
3. Decision 7 follows: an answer Silas writes more than ten minutes after an outside turn is a clean answer, and a reply to it runs as a typed message does.
4. An outside turn stamped after the message (the clock went back) counts as recent: a clock change never lifts the hold early.
5. The held reason, to the owner and to Silas, says it is about a message just before this one.

## Consequences

- A typed change hours after an outside read runs as any typed change does.
- What was given up: outside words an answer repeated stay in chat memory, and a typed "yes" eleven minutes later can run the first change they led to. ADR-0056's naming rule still holds every later change of that turn.
- Revisit if an outside portal's words are seen steering a turn past the window.

## Alternatives considered

- **Forget the outside turn after ten minutes.** Loses the conversation the owner was having.
- **Hold for as many turns, not minutes.** A burst of messages ends it in seconds; a quiet chat keeps it for days.
