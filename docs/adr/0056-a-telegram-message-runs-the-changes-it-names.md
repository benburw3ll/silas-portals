# 0056. A Telegram message runs every change it names

- Status: Accepted (2026-11-22, in the pull request that builds it)
- Date: 2026-11-22
- Deciders: Benny (owner: asked in one Telegram message to tick three foods, one was ticked and two waited behind Save; "I shouldn't have to save like that"); drafted by Claude from #1118
- Amended in part by: [0080](0080-a-cart-ask-confirms.md) (decision 1's naming rule steps aside for the owner's own cart ask: the Amazon confirm that follows the add)
- Supersedes: [0050](0050-a-conversation-keeps-one-plan-open.md) decision 11, its second point ("a message whose turn asks for a second change: the first has run; the second and every later one of that turn are held"). The rest of 0050 stands.

## Context

ADR-0050 made a plain Telegram message run its first change and hold every later one in a list with Save and Cancel. The point was to catch changes Silas adds on its own: a message that asks for one thing should not quietly change three. In use, the common case of a message with several changes is the owner naming them outright ("tick Food A, Food B and Food C"), and holding two of them behind a button asks the owner to say yes twice to something they already asked for. Silas then guessed at why they waited (#1119).

What core can tell without AI: which action each call is, what its input holds, and the words the owner typed. It cannot read intent, so the rule has to be a plain comparison of the call's input with the message's words, and it has to fail towards holding.

## Decision

1. **A plain Telegram message runs the changes it names.** Its first change runs, as before. A later change of the same turn runs at once too when both hold:
   - **The same action, in the same shape,** as a change that already ran in this turn (three ticks, two weigh-ins): the same fields, the same op and the same switches, only its texts and numbers differing. A change of a different action, or of the same action with another op or a switch the other way (a remove after a "make optional"), is a different kind of thing, and stays held.
   - **The message names its input.** Every text and number in the call's input, other than an op's name, is in the owner's own words of this message: its words appear in the message in order and next to each other, a plural counting as its singular. A text may be named without its amount in brackets ("Rice (1 cup)" is named by "rice") or without a folder before a colon ("Meal 2: Rice" is named by "rice"). A number is named by its digits. A call whose input has no text or number names nothing. The words are what the owner typed: never the message they replied to, a tool's result or Silas's own words. Core checks this before the call, with no AI.
2. **Still held**, with the reason Silas is given and the list it opens, as in 0050: a later change of an action that hasn't run this turn; one whose input holds something the message doesn't name (a change Silas adds); every change of a message sent with `/hold`; every change of a late message (#86, its own Run button); and, in a turn Silas starts, every `ask` change (0025). A write whose `may` is `ask` runs only where the owner's message names it; `never` is never offered or run.
3. **The list** opens only for what is held, and shows the changes that ran as done, as 0050 decision 11 had it for the first one.
4. **Unchanged.** The AI caps and their path, Save spending no AI, and the logs: counts and action names, never an input or the owner's words.

## Consequences

- "Tick A, B and C" ticks all three with no list; "tick A and B" where Silas also calls a tick of C ticks A and B and holds C in the list.
- A message that names changes of two different actions ("log my weight and tick the oats") still runs the first and holds the second. That is the case 0050 was most careful about, and the one to revisit if the owner finds it gets in the way.
- Silas is told the rule in its prompt (#1119) and in the reason a held call gets, so it can say why something waited.
- Watch: a call whose input text Silas shortens to a word the message has ("rice" for "Rice (1 cup)") runs; one whose text Silas expands beyond the owner's words ("Chicken breast" for "chicken") is held. Holding is the safe failure.

## Alternatives considered

- **Any action whose input the message names** (not only the same action as one that ran): closer to "every change the message names", but a different action is where an added change is hardest to tell from an asked one, and the owner's finding was about one action repeated. Not taken; the recommended rule in #1118.
- **One word of the input in the message is enough:** "Food D" would be named by a message about "Food A", since both have "food". Too loose.
- **Ask a model which changes the message names:** an AI call on every multi-change message, and its answer is a guess core can't check. Not taken.
- **Run every change of a plain message:** drops the guard 0050 exists for. Not taken.
