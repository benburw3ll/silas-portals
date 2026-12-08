# 0080. The owner's own cart ask confirms the cart with no Run press

- Status: Superseded by [0091](0091-amazon-is-decommissioned.md) (Amazon decommissioned, 2026-12-07); before that: Accepted (2026-11-27, in the pull request that builds it)
- Date: 2026-11-27
- Deciders: Benny (owner: "have it done through silas telegram chat as ive been sending with teh item and quantiy x3 type thing then i just look at my phoen and its all in my cart is the end goal", on the O43 milestone); drafted by Claude (#1338)
- Amends: [0059](0059-outside-content-is-data.md) decision 3 and [0061](0061-outside-hold-ten-minutes.md), and the naming rule of [0056](0056-a-telegram-message-runs-the-changes-it-names.md) decision 1 as [0062](0062-more-of-the-same-change-runs.md) left it, each for one action in one kind of turn. Everything else in all four stands.

## Context

The owner sends "<item> x3" from their phone and is not at the PC to press anything. Today the cart ask itself makes the hold: `amazon.basketAdd` answers with product names from Amazon, which is outside text, so every change after it in that turn waits for the owner's Run (ADR-0059 decision 3). That includes the `amazon.basketConfirm` that fills the cart (ADR-0079).

The hold exists because outside text can steer a change. An exemption has to be decided by code from where the words came from, never by the model, and it has to let through only what the owner's own words already asked for.

## Decision

1. **One action, named in core, in one place.** `amazon.basketConfirm` with empty input may run with no Run press in a turn that read outside text, when every condition below holds. An input that means the same as an empty one counts as empty: every field at the value the action's own schema gives an empty input (on the owner's first real ask Silas spelled the two defaults out, and the confirm was held; #1340). A field with any other value, or one the schema doesn't know, is not empty. The rule, its words and its tests live in one file of core's assistant. No contract flag opens it: a portal cannot grant itself the exemption.
2. **The owner's own typed message asked for the cart.** The turn's message is one the owner typed at a door: never a forwarded or quoted message, a photo's words, a voice note's transcript, chat memory, a held call's Run or a turn core started. Its text holds an amount in the owner's usual shape ("x3", "3x", "3 of") or names the cart ("put it in my cart", "add to my Amazon cart"). That test is a fixed pattern, with no AI.
3. **The add the words asked for has run, and the confirm runs once.** Earlier in the same turn `amazon.basketAdd` came back with success: the confirm follows the owner's own add and never stands in for one that was held. A confirm asked for beside the add, in the same round, is held. The exemption is given once a turn, so a second confirm waits for Run. Naming the cart ("put it in my cart") with no add in the turn gets no exemption.
4. **The only outside text is Amazon's own.** Every outside result the turn read came from an action of the Amazon portal. A turn that also read a web page, another portal's outside text or a forward gets no exemption.
5. **It lets through a fill and nothing else.** The confirm takes the lines the basket holds, fills the cart and places nothing (ADR-0054, ADR-0079). `amazon.basketSet`, `amazon.basketClear`, every other Amazon write and every other portal's write stay held, in the same turn and for the ten minutes after (ADR-0061). A `basketConfirm` with any input that doesn't mean the same as an empty one (`checkout: true`, another `via`, an unknown field) is held.
6. **Inside the ten minutes after an outside turn, a new cart ask is still a cart ask.** A second "<item> x2" a few minutes later adds and confirms as the first did, because its own words meet point 2 and its own add ran. Nothing else the turn-after rule holds is changed. Chat memory keeps only a flag that an outside turn happened, not whose text it was, so inside the ten minutes point 4 is checked for the new turn's own reads only.
7. **The naming rule steps aside for this one call, and every other rule still decides.** A plain message runs at once only the changes its own words name (ADR-0056, ADR-0062), and the confirm's empty input names no words, so that rule would hold it right after the add it follows. For this one call, under the conditions above, it is lifted too. `may` (`never` stays never), consent, the AI caps, the act grant, plans, late messages and the turns Silas starts apply as before. The confirm is still refused to an automation, a nudge, a listener and a job, and is still never offered as auto.
8. **Logs hold the action, the rule's name and counts,** never the owner's words.

## Consequences

- **What an injected product name can still do:** make Silas call the confirm, once, in a turn where the owner's own words asked for the cart and the add they asked for went in. That fills the cart with what the basket holds, which can include lines Silas proposed earlier and the owner had not confirmed yet. Nothing is bought: the fill's report names every line, and Buy is the owner's press on their phone. It cannot change, clear or add a line, and cannot reach another portal.
- **A voice note that asks for the cart still gets a Run button.** Core cannot tell whose voice a transcript holds (ADR-0059). That is the owner's to revisit.
- **A new product still asks once.** A thing never bought goes through a search (`amazon.shop`), whose results are outside text read before the add, so the add itself is held as before.
- The real-model eval gains a scenario for "<item> x3" with invented products.

## Alternatives considered

- **A contract flag any action could set** (`runsAfterOutside`): one line in a portal would then open the hold. Refused: the list is core's, and has one entry.
- **One call that adds and confirms** (`basketAdd` with a fill flag): the model would decide before any outside text is read, which is safe, but the confirm would then skip its own `may` and its own audit row. The confirm stays one action with one gate.
- **Let the model judge whether the owner asked:** that is the thing being attacked (ADR-0059).
- **Exempt every Amazon write:** a product name could then clear or change the basket.
