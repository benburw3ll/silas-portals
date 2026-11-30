# 0082. A ticked Save lets one automation run without asking

- Status: Accepted (2026-11-29, in the pull request that builds it)
- Date: 2026-11-29
- Deciders: Benny (owner: "a tick box on the card", so that Silas keeps asking before it switches other rooms and this one automation does not); drafted by Claude (#1353)
- Amends: [0025](0025-portal-masters.md), "What `may` means", for an automation's own call under `ask`. Everything else in it stands.

## Context

The owner asked Silas for one automation: a room's lights turn off after they have been on for a set time, "without asking me". The portal's write is `may: ask`, as every write is until the owner says otherwise (ADR-0025). So the automation was saved switched off, with a step to take in the hub: set the action to Auto. That step is wider than the ask. Auto lets every caller use the action, and Silas in chat would then switch any room without asking. The owner wants asking kept everywhere else.

An automation the owner saves has already been shown whole: the list item names every part and every value, and the Save applies exactly that (ADR-0050). What is missing is a way for that press to also say "and this one may run by itself", without touching `may`.

Permission must be decided by code from the owner's own press, never by the model, and it must cover only what the owner saw.

## Decision

1. **An automation can hold the owner's OK.** The `automations` row gets `ok_stamp`, null by default: a hash of the spec, of the param values that apply and of which of its calls were `ask`, as they were when the owner gave the OK.
2. **The OK holds only while the stamp matches.** A change to the spec, to a param value that applies, or to which of its calls are `ask` makes it stop holding, with no code path that has to remember to clear it. The automation then reads as it would with no OK, and the owner gives it again or not. A run already under way keeps the stamp it started with: an OK given later is for the automation as it reads then, never for a run that began before it.
3. **Two presses give it, both the owner's own:** the Save of a chat's list on the desktop with the item's "Without asking" box ticked, and a switch on the automation in the hub's Automations page. The hub's switch also takes it away.
4. **Nothing else gives it.** Silas's automations tool has no field for it, and switching one on there never gives it. A proposal never carries it. A portal's code, a portal's default automation as shipped, an MCP call and Telegram's Confirm never give it: those leave the automation as it is today, off or asking, with the step named.
5. **The box is never ticked for the owner,** and it is not drawn for an item that may come from text the owner didn't type (ADR-0059). It is drawn only when a call of the spec is `ask`; a call set to `never` gets no box and still says why it can't run.
6. **At run time the host's guard lets it through:** a call whose caller is that automation, on an action whose `may` is `ask`, runs when the engine says the automation's OK holds now. `never` still refuses. Every other caller is judged as before: Silas in chat, another automation, a nudge, a portal.
7. **It covers the automation's own calls only.** What a called action starts further down the chain (a listener, another portal's write) is judged as before (ADR-0026).
8. **Audited with ids only:** the giving, the taking away and each call that ran under it, where portals' and automations' calls are already audited (#157). Never a spec, a title or a value.
9. **The limits stand:** the cooldown, the runs per hour and the chain's depth are unchanged.

## Consequences

- "Do this by itself, and keep asking me for the rest" is one tick on the card the owner was already reading.
- `may` stays the owner's portal-wide word and is still changed only by the owner's own edit. The OK is narrower: one automation, as shown.
- A changed automation asks again. That is on purpose, and it means editing a room in the hub turns the switch off until the owner flips it back.
- An automation with the OK writes with nobody watching. The card's lines are the protection, so they must stay whole (#1351): a value the words don't hold is shown as it is.
- Revisit if owners want the OK from Telegram: a second Confirm button would do it, and was left out so the phone's one-tap Confirm never widens what runs unseen.

## Alternatives considered

- **The tick sets the action to Auto for the whole portal.** One switch fewer in the model, and it is what the step says today. The owner wants asking kept for other rooms, so it lost.
- **Save alone is the OK, with no box.** One press would both save and widen what runs unseen; a box makes the second thing its own choice.
- **`may` per target (a room, a list).** Every portal would have to say what a target is, and an automation's call can name targets by a param. Too wide a change for this ask.
