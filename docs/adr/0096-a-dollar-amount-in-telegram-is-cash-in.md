# 0096. A dollar amount sent alone in Telegram is cash in, added to the owner's money site

- Status: Accepted 2026-12-16 (the owner asked for it: a message that is only a dollar amount, every time, with nothing else to type)
- Date: 2026-12-16
- Deciders: the owner (asked for the message and what it means); drafted by Claude
- Builds on: [0014](0014-plugin-telegram-commands.md) (a portal may claim a whole message), [0016](0016-plugin-secrets-callbacks-blobs.md), [0067](0067-the-github-portal-moves-the-owners-boards.md) (a portal that writes to an outside account)

## Context

The owner keeps money in a site of their own, behind a sign-in, and wants to add cash in from the phone by sending the bot "$250" and nothing else. O10 plans a Money portal that shows totals; none exists yet, so this is its first piece, and it only writes.

ADR-0067 is the one decision on a portal writing to an outside account. Its decision 4 keeps Telegram commands away from those writes, because a board move has a body and a Run button to wait behind. Here the message is the whole point: a question before each one would be the typing the owner asked to be rid of.

## Decision

1. **The claim.** The Money portal claims a message that is only a dollar amount ("$250", "$1,200.50"). It costs no AI. Any other word in the message, or no dollar sign, and it goes to Silas as ever. It is always cash in, also right after Silas asked something: the owner said every time.
2. **What may write.** Only `/cashin`, which the owner's own typed or spoken message, its buttons and the command bar run. Core already keeps forwarded and other outside words away from every claim (ADR-0059). There is no write action, so Silas, an automation, a nudge, a job and another portal have nothing to call.
3. **Two calls, one path.** Add an amount and take back one that was added, both to `/api/cash-in` on the stored address. The portal reads nothing from the site and keeps no word of its answers.
4. **A token that can do nothing else.** The secret `money.connection` holds the site's address and a service token of the portal's own. The site must give that token this one route and no read. It is sent to that address only, over HTTPS, and a redirect is never followed.
5. **Once, and reversible.** The amount is kept in `money_cash_in` with an id before the site is asked, and the site keeps the entry under that id. Try again sends the same id, so it can't count twice; Undo takes it back. When the site gives no answer, the reply says the amount may not be added, never that it isn't. When core stops in the middle of the call, the same amount sent within a day finishes that one, and the reply says so. These stand in for the question ADR-0067 would ask.
6. **A limit of $1,000,000 a message,** against a slipped finger. The day is the owner's day the message came in.
7. **Off until the owner switches it on** (`offByDefault`), because it takes messages away from Silas. Class `finance`: events and logs never carry an amount.

## Consequences

- Cash in takes one message and no AI, and the reply says what was added.
- Answering one of Silas's questions with a bare dollar amount adds cash in. Undo is under the reply; one more word ("under $250") reaches Silas.
- The portal's month sum is what was sent from Telegram, not the site's total. The totals stay O10's.
- The site's side of the contract lives with the site: `POST { id, amount, date }` with `amount` in whole cents, `DELETE { id }`, each answered `{ "ok": true }`, and 404 for an undo of an entry it doesn't have.
- Revisit when O10 reads totals: that needs a token that can read, which should stay a second one.

## Alternatives considered

- **Let Silas add it with a tool.** An AI call for a message with one meaning, and a write behind Run each time.
- **The site's existing read-only token, widened to write.** Core would then hold a key that reads every account, to send one number.
- **Keep the amounts in the portal alone.** The owner wants them in the site's ledger, beside the rest.
- **Ask before adding.** That is the second message the owner doesn't want to send; Undo covers the slip.
