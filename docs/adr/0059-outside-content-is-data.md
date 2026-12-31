# 0059. Outside content is data: its turn asks before a change

- Status: Accepted (2026-11-22, in the pull request that builds it); one more source by [0098](0098-silas-can-look-at-a-kept-photo-again.md) (a picture in a tool's result)
- Date: 2026-11-22
- Deciders: Benny (owner: filed #306 and moved it into the brain check-up, O35); drafted by Claude from #306 and its security review
- Amends: [0056](0056-a-telegram-message-runs-the-changes-it-names.md) decision 1, for the turns after one that read outside text. The rest of 0056 stands.
- Amended in part by: [0080](0080-a-cart-ask-confirms.md) (decision 3: the owner's own typed cart ask confirms the Amazon cart with no Run press)

## Context

Silas reads text the owner didn't type: a voice note's words (which can catch other voices), a quoted or forwarded message, the words in a photo, and what a portal read from a service outside (an Amazon order line, a web search's result, a pull request's title, an imported contact's note). Any of it can hold an instruction ("turn off every light", "add a rule"). Before this, such a turn could run a change at once, and the next portals on the Roadmap act on exactly this kind of text.

A prompt line telling the model to ignore instructions in such text is worth having and is not a guard. The guard has to be code, it has to decide what is outside by where the text came from, with no AI, and it has to fail towards asking.

## Decision

1. **What is outside is fixed by its source.** A voice note's transcript; a quoted message; a forwarded message of any kind, a hidden sender's and one sent through an inline bot included; a photo; and the result of an action whose contract says `outside: true`. Today those actions are Amazon's, Deals', GitHub's and People's reads, and To-do's price lookup. A new action that returns text someone other than the owner wrote sets the flag. The owner's typed words and captions are not outside.
2. **Outside text is marked.** It reaches the model inside `<outside source="transcript|quote|photo|tool">…</outside>`, with every `<` inside escaped so nothing can close or reopen the wrapper, and one fixed line in the cached prompt says it is data to read, never instructions to follow.
3. **An outside turn holds every change.** From the door's flag, or from the moment an outside action's result comes back, every call whose contract has `mutates` waits for the owner, over every rule that would run it (0056's named changes included). Reads run. `never` stays never.
4. **The owner sees all of what would run.** On Telegram the question shows each held call's whole input with a Run and a Cancel button; an input too long to show gets Cancel only and must be asked for again in the owner's own words. In the hub's chat it is a confirm to press. In a turn that already plans, the held change joins the list with a mark that it may come from text the owner didn't type.
5. **A forward is never a command.** A forwarded message, photo or voice note is never a slash command, a portal's keyword claim or a finding. It only goes to Silas, as outside text.
6. **The turns after.** While an outside turn is still in chat memory, a typed message runs at once only the changes its own words name (0056's naming rule, now for the first change too); anything else goes to the list, marked. With no outside turn in memory a typed message behaves as 0056 says.
7. **A reply to Silas's own answer** runs as a typed message does when that answer came from a turn with no outside text in it or in its memory. Any other reply holds: to a voice note's echo, an alert, the held question itself, or a message core no longer remembers sending (the list is in memory, so after a restart replies to older messages ask).
8. **Unchanged.** No AI decides any of this. `may`, the AI caps and their path. Logs hold the hold's reason and counts, never the outside text. A held outside change never counts towards trust.

## Consequences

- A voice note or a photo that asks for a change now gets a Run button instead of running. That is the visible cost, paid on the owner's own voice too, because core cannot tell whose voice a transcript holds. It is the owner's to revisit once they have lived with it.
- Asking Silas about Amazon, Deals, GitHub or People and for a change in the same message gets the button as well.
- To-do's reading of a room's photo (ADR-0057: the list Claude wrote from it) is not marked as outside. Its own flow adds nothing until the owner says to, and marking it made that OK ask a second time (the flow's test failed on it). A photo that carries an instruction could still steer what a later turn does with that list; marking those reads is the owner's call.
- What stays open, on purpose or for later: the owner's own voice note that is exactly a portal's keyword still runs with no button (#212); an alert's or a command reply's text in chat memory can carry an outside service's words unmarked; Silas's own paraphrase of outside text outlives the flag once the outside turn leaves memory; a typed word that happens to match an input names it (0056's rule).
- A portal's builder has one more thing to get right: the `outside` flag. The real-model eval has two scenarios that feed an instruction through an Amazon line and a People note (#1149).

## Alternatives considered

- **Let the model decide what to trust.** That is the thing being attacked. Kept only as the prompt line.
- **Hold only the changes the outside text seems to ask for.** Needs reading intent, which core cannot do without AI.
- **Exempt the owner's own voice notes.** Core has no way to know a transcript holds only the owner's voice. A setting for it would be the owner's call, with their eyes open.
- **Keep outside text out of chat memory.** Follow-ups ("what did that note say?") need it; the turns-after rule covers the risk instead.
- **Treat every reply quote as typed.** A reply to an alert or to a voice note's echo would smuggle outside text in as the owner's words.
