# 0062. More of the same change runs, named or not

- Status: Accepted (2026-11-24, in the pull request that builds it)
- Date: 2026-11-24
- Deciders: the owner (#1183); drafted by Claude
- Amends: [0056](0056-a-telegram-message-runs-the-changes-it-names.md) decision 1. The rest of 0056 stands, and so does [0059](0059-outside-content-is-data.md) with [0061](0061-outside-hold-ten-minutes.md).
- Amended in part by: [0080](0080-a-cart-ask-confirms.md) (decision 1's naming rule steps aside for the owner's own cart ask: the Amazon confirm that follows the add)

## Context

ADR-0056 decision 1 ran a later change of a plain Telegram message when it was the same action in the same shape as one that ran, and the message named its input word for word. People don't talk like that: "tick the oats, all the fruit and the chicken" names a group, a short name and a section, and only the first tick ran (#1183). The naming test was there to catch a different kind of change Silas adds on its own, and the same-shape test already does that.

## Decision

1. A later change of a plain Telegram message runs at once when it is the same action, with the same fields, op and switches, as a change that already ran in this turn. Its words need not be in the message. A switch is a boolean, or a string field the contract limits to fixed values (an enum, read from its JSON Schema): `power: "off"` after `power: "on"` is another kind. A contract whose schema can't be read runs nothing this way.
2. At most 20 changes run that way in one turn, the first included (`SAME_KIND_RUNS`); the rest wait in the list.
3. Still held unless the message names its input: a later change of an action with a `risk` (it deletes, moves money or handles a secret), or one with an op that deletes (`remove_item`: an op starting with one of `ACTION_RISK_WORDS`).
4. Still held, as before: a change of a different action or op, a switch the other way, every change of `/hold`, of a late message and of an outside turn (0059 decision 3), and `never`.
5. After a recent outside turn (0061) every change, the first included, keeps the naming test.
6. The answer lists each change that ran, one line per change.

## Consequences

- One message that asks for ticks ticks them all.
- What was given up: Silas can tick one item more than was asked, in the same kind of change. The owner sees it in the answer and undoes it.
- `may` is not part of this rule. Every write the owner has not made `auto` reads as `ask` (`masters.ts` `mayOf`), and in the owner's own turn `ask` already runs the first change; holding it would leave every tick as before.

## Alternatives considered

- **Fuzzy naming** (short names, typos, group words). It guesses at language and still misses a section's name.
- **Hold `ask` actions unless named.** That is every write the owner hasn't made `auto`: the fix would do nothing.
