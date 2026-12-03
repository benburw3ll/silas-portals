# 0040. One list for what sits on the desktop

- Status: Accepted for building (2026-11-19; on 2026-11-26 [0069](0069-the-desktop-grows-as-one.md) replaces the rows of three and the four-row cap with one packed grid)
- Date: 2026-11-19
- Deciders: Benny (owner: asked for fuller views on the desktop and for the slot menu to be rethought); drafted by Claude from that request, the code as built and [0039](0039-the-console-is-the-only-desktop.md)
- Amends: [0032](0032-a-slot-runs-a-portals-card.md) (the slot count and empty slots go) and [0038](0038-the-console-and-pinned-bodies.md), decision 6 (six kept, the hidden tile, the order)

## Context

The desktop shows a portal in two ways. A glance slot is a tile of 288 by 80 with the portal's glance view (ADR-0030, ADR-0032). A kept body is the portal's whole body in a window of its own (ADR-0038). They are chosen in two places with two rules: a count of slots with a native select for each, saved with a button, and a list of up to four kept bodies.

The owner, 2026-11-19:

> "i want them to have fuller views as i want them on teh desktop so i can see it without having to click into things. the set up of picking 6 is fine now, but we shoudl be able to add more, there shoudlnt be placeholders for ones that arent picked. and that menu is ugly. rethink that system."

What is true today:

- `slots` is `{ count, views }`: a count of three by default, at most six, with an empty entry for a slot with nothing in it. `kept` is an ordered list of at most four portal ids. The Desktop page edits `slots` as a whole and saves it with a button.
- The shell draws the tiles in the slots' order, up to two rows of three, and places the kept bodies in the kept list's order.
- The portal order (0039) orders the rail only.
- A portal can be both a tile and a kept body.

## Decision

1. **Two sizes, one control.** Glance is today's 288 by 80 tile, a slot's view. Full is the portal's body kept open (ADR-0038). A row's control has three positions: Off, Glance, Full. It is a flat segmented control in the console's look: a grey selected segment, never gold, never green.
2. **A portal is on the desktop once.** Full wins: while a portal's body is kept, its tile is not drawn. "Let go" on a body returns the portal to what it was before: Glance if it has a glance entry, else Off.
3. **One order for everything.** The portal order (0039) orders the rail, the tiles and the kept bodies. Each row has up and down buttons. Tiles fill rows of three in that order; bodies are placed in that order.
4. **Caps follow the screen.** Glance: up to 12 (four rows of three). Full: up to 6. The shell draws, in order, what fits and leaves the rest out; the switcher tile stays for the tiles left out. The caps stay because each full body is its own renderer, a widget window's cost (ADR-0010), and more than four rows of tiles would cover the desktop.
5. **No medium size.** A third size would need a new view written for every portal. The full body in the console family is already the dense view. It is revisited only if the owner asks after using Full.
6. **Choosing the glance view.** When a portal offers more than one glance view, a second small segmented control with the views' names shows in the row, only while Glance is chosen. With one view nothing shows. The default is the portal's first declared glance view.
7. **Saving.** Every change saves at once, one request per change. There is no Save button and no "Saved". On a failure the control returns to its old position and the row shows one red line.
8. **Rows that cannot be shown.** A portal that is off or needs setup: its row is dimmed and only Off is active, with "Switch the portal on first" or its setup state in amber. A portal with no glance view: the Glance segment is disabled.
9. **No room.** If the hub can read the shell's last placement, a row left out says "No room on this screen" in amber. If it cannot, one static line stays under the table: "Items that do not fit the screen are left out, last first."
10. **The page.** The Desktop page's list is titled "On the desktop": one table of every portal in the portal order, hairline rows and a foot line with counts ("3 at a glance · 2 full"). After 0039 nothing else is on the page.
11. **On the desktop itself** nothing new: a body's header keeps "Keep open" and "Let go". A quick control on a tile is a later idea.
    - 2026-11-26: the rail key is the first quick control: one key a manifest may declare on its portal's console row, which opens the body on that view, GitHub's Board first ([0067](0067-the-github-portal-moves-the-owners-boards.md), #1249).
    - 2026-12-03: the rail key is gone (the owner: it did nothing). GitHub was its only user, and its body already opens on the view it showed last, so the manifest's `railKey` was removed with it. A quick control on the desktop is a later idea again.

### What is saved

- `slots` becomes a plain ordered list of `{ portal, view }`: no empty entries, no count, at most 12, a portal at most once. Reading the old `{ count, views }` gives its non-empty views in order, with later duplicates of a portal dropped. `MAX_SLOTS` goes from 6 to 12.
- `kept` stays as it is. `MAX_KEPT` goes from 4 to 6.
- Off is not in `slots` and not kept. Glance is in `slots` and not kept. Full is kept, and its `slots` entry is left as it was.

### The route

One new route, `PUT /v1/layout/<portal>/desktop`, with `{ show: "off" | "glance" | "full", view? }`, for the admin only like the kept route. It changes that one portal in both lists inside one store transaction, because a page that writes whole lists can undo another writer's change (the lost update the security review of the kept route found). Off removes the portal from both lists. Glance adds or updates its entry and removes it from `kept`. Full adds it to `kept` (the cap answers 409, as today) and leaves `slots` alone. The kept route stays for "Keep open" and "Let go".

### The shell

Tiles are the `slots` entries whose portal is on and not kept, in the portal order; the most rows are four instead of two, and the rule that drops rows on a short screen and the switcher tile stay. Kept bodies are placed in the portal order, six at most.

## Consequences

- The owner's six slots carry over, and tiles now follow the portal order, not the slot order.
- Full is the same thing as "Keep open". Up to six full bodies and twelve tiles can be on the desktop, a portal in only one of them.
- Up to six full bodies is more renderers than ADR-0038's four (about a widget window's memory each, ADR-0010). The owner chooses each one, the cap bounds the total, and a screen with no room leaves the last ones out.
- ADR-0032's count and its empty slots go; its card (a slot that runs its portal's own card) is unchanged. ADR-0038's decision 6 reads six, with a kept portal's tile hidden and the order the portal order.
- The hub no longer writes whole lists, so it cannot overwrite what the shell or the body's own control just changed.
- Until the table lands, the Desktop page after 0039 has no way to pick tiles; the existing slots keep working.
- No medium size is built.

## Alternatives considered

- **Keep slots and add a count.** It keeps the placeholders and the menu the owner called ugly.
- **A medium size between Glance and Full.** It would need a new view for every portal and a third cap; the console's full body is already the dense view.
- **Let a portal be both a tile and a kept body.** It shows the same portal twice and spends a renderer on a view the full body already holds.
- **Save the whole table with one request.** A page holding a stale copy of both lists could undo a change made meanwhile from a body's own control; one portal per request cannot.
- **No caps.** Each full body is its own renderer, and more than four rows of tiles cover the desktop.
