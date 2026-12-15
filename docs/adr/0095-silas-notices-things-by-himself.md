# 0095. Silas notices things by himself, behind a bar chance can't pass, and the weekly report says only those

- Status: Accepted
- Date: 2026-12-14
- Deciders: Benny (owner), drafted by Claude

## Context

The owner has had no weekly report worth reading, and nothing Silas found by himself beyond the rules the owner set. Both were true for a plain reason: no code looked. The weekly brief (#147) restated each portal's daily line, the goals met and the nudges' counts, which the owner already sees on the desktop. The stats module (#107) answered only a question the owner thought to ask.

Looking is easy to do badly. A home has a dozen daily numbers, so a nightly search asks dozens of questions, and one in twenty of them looks like a finding by chance alone. Daily numbers also drift and follow the week, so two of them often move together with nothing between them. A coach that reports such things teaches the owner to ignore it. An earlier look over this kind of data with a plain correlation gave only chance hits.

## Decision

1. **A nightly look, with no AI.** The job `core.notices` (05:40 owner time, after the day's lines are closed) reads what the portals already write for core: the shared timeline (ADR-0086), the goals their `met` hook judges, and the tracked reminders. The rules are pure functions in `apps/core/src/notices/find.ts`. It sends nothing.
2. **Seven kinds,** worth telling in this order: a reminder nearly always skipped; a reminder acted on much later than it goes out; two portals' numbers that go together; a habit that stopped; a goal met much less or more than before; weekends unlike weekdays; a week unlike any before it.
3. **A portal opts each number in.** A `knows.data` entry takes part only with a `notice`: its label, whether it is something the owner does (`lever`), something that follows (`outcome`) or both, whether it belongs to the morning or the day, and which way is better. A new portal adds a line; a new number is never told by accident.
4. **The bar.** Every kind has a minimum history and a minimum size. The answers of one kind in one night go through Holm's correction together. A link also has its drift, its weekday pattern and its carry-over from day to day taken out, and must hold in both halves of the history. A week counts as unlike the others only when its swing beats every earlier week's by a quarter. Those two kinds use 0.01 in place of 0.05, because they are asked again as days come in and have the most ways to look real. Over 2,000 invented homes of pure noise, some of it drifting, a false link came out of 0.1% of them, weekends unlike weekdays out of 0.6% and an odd week out of 3.0%; a smaller run of the same is a test. Most nights find nothing, and that is the right answer.
5. **Ids and numbers are kept, words are not.** The `notices` table holds ids, owner days and numbers. The sentence is made when it is read, from the portals' own labels, so no habit's name is stored or logged. It says what goes with what, never what causes it. Core, not the model, says what is worth a try, and only when the way the owner already wants a number to go goes with the better outcome. A link that would tempt the owner to more of something they are cutting down is never told.
6. **The weekly report says only notices:** at most three the owner hasn't been told in four weeks, the most useful first. One AI call with no tools picks and words them, and core checks each item: a number, a sum or a cause its notice doesn't hold, and the notice's own sentence goes in its place. With no key or a cap reached, the same sentences go plain. With nothing new it is one line and no AI call.
7. **One button for a fix.** Where one change would help, it is filed as a proposal and its button is under the item: a reminder switched off, or a goal moved to the time the owner really does it. The button makes the very change it names, whatever was found since. Nothing changes without the press, only core files these two kinds, and a value the owner changed meanwhile wins.
8. **Not useful is learned from.** It keeps that notice out for good, and two of one kind in 90 days rest the kind for 90 days. Taking the answer back in the hub undoes both.
9. **Consent holds** (ADR-0077). A notice reaches the AI, a chat or Telegram only when every class it is made of may. A goal or a reminder counts as the strictest class its portal holds.
10. **In a chat,** `assistant.noticed` reads the same notices. A report, or "how am I doing", starts from them, and portals' numbers are given only when asked.

The report stays one live call, not a batch. ADR-0023 sends work that can wait to the Batch API; this is one small call a week, the message should go at the time the owner set, and the check in point 6 needs its answer at once.

## Consequences

- The report can be one line for weeks on a new home, since most kinds need 6 to 8 weeks of days. Then it says which number is nearest to enough.
- Holm's correction over many questions hides weak but true links. That is the price of trusting the ones that are told.
- A new kind is one rule in `find.ts`, its sentence in `words.ts` and its place in the order.
- A portal that writes no daily numbers can't be noticed in. To-do, the doorbell and the lights now write theirs (#1483, #1402).
- Revisit the bar if the owner calls more than one notice in three not useful.

## Alternatives considered

- **Let the model read the week and say what stands out.** It costs more, can't count, and finds a pattern in any noise it is shown. The model now only picks and words what core has checked.
- **Keep the brief and add findings under it.** The owner asked for no data they can already see, so the recap had to go.
- **Alert as soon as something is found.** A portal sends nothing first that the owner didn't ask for. The report is once a week, and a chat is when the owner asks.
- **Act on a finding without asking.** Silas never changes his own behaviour silently (#148).
