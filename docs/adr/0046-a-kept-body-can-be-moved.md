# 0046. A kept body can be moved, and a portal may ask for a larger one

- Status: Accepted for building (2026-11-20: the owner asked for it; on 2026-11-26 [0069](0069-the-desktop-grows-as-one.md) supersedes decision 3: the grid packs around a placed body, and no body opens on the stage)
- Date: 2026-11-20
- Deciders: Benny (owner: asked on 2026-11-20 for a GitHub pane that stays on the desktop, is bigger than the others, is switched on in the hub and has a lock to move it); drafted by Claude from that request and the code as built
- Amends: [0038](0038-the-console-and-pinned-bodies.md) and `docs/design/desktop-console.md` section 9 (a kept body "cannot be dragged or locked, and its size and place are never saved"); and [0039](0039-the-console-is-the-only-desktop.md) decision 2 for kept bodies only (dragging and a lock come back for them; `windows` mode stays removed)

## Context

A body kept open sits where the shell's rule puts it (`place_kept`): a row right of the console, then rows above it, in the portal order. It is never larger than the console's pane, 656 by 632, and scrolls inside past that. It cannot be dragged, and nothing about its place is saved.

The owner, 2026-11-20, with many agent sessions opening pull requests at once: a larger pane on the desktop that watches GitHub (runners online, pull requests by repository with links) to glance at while working, switched on or off in the hub, "and we can have it have a lock icon that can move the widget around as i want it too".

What is true today:

- ADR-0039 removed `windows` mode with its dragging, its lock pin and its saved positions. Those rows stay in the database, unread.
- The word "pin" belonged to that lock (`LockPin`); a kept body is "kept open", never "pinned".
- A portal switched off is off in the hub's Portals page; a portal whose service talks to the network can ship off (`offByDefault`, ADR-0034).
- The Desktop page's Off / Glance / Full (ADR-0040) is how a body becomes kept.

## Decision

1. **A lock on every kept body.** A kept body's header has a lock control beside "Let go", with a padlock glyph of its own. It starts locked. Unlocked, the header is a drag handle and a "Put back" control shows. Only a kept body has it: not the pane, not the hub's page, not a tile. The word is "lock"; "pin" stays retired.
2. **Where the owner puts it stays.** A move the owner makes while unlocked is saved half a second after it stops, and again when locked. The place is the body's top-left in logical pixels from the gate monitor's work area, kept in core as the scene part `keptPlaces`, changed one portal at a time through `PUT /v1/layout/<portal>/kept/place` (`{ place: { x, y } | null }`, admin only, 409 for a portal not kept). The shell never saves a move it made itself. Every body starts locked after a restart; the lock is not saved.
3. **Placed bodies first.** The shell puts a body with a saved place there, moved wholly inside the work area if the screen changed; the other kept bodies flow by `place_kept` as before, without regard to placed ones (an overlap is the owner's choice). "Put back" forgets the place, and the body flows again. Letting a body go forgets its place.
4. **A portal may ask for a larger kept body.** A manifest's `kept: { width, height }` is that portal's largest kept size, from the pane's 656 by 632 up to 1280 by 1000, whole pixels. Core answers it with the kept list (`kept.sizes`); the shell caps the body at it and at the work area. Bodies that don't ask keep the pane's size.
5. **Links leave for the browser.** A body's `https://` link opened in a new window opens in the default browser; any other scheme is refused. The body's own page never navigates away.
6. **The GitHub portal is the first to use it** (`plugins/github`, #947, #948): off by default because it talks to the network, switched on in the hub, kept open from the Desktop page's Full, `kept: { width: 820, height: 880 }` (a body 760 wide inside the frame).

## Consequences

- A kept body can cover another or the console if the owner puts it there; the shell's rule no longer guarantees no overlap for placed bodies.
- Placed bodies stay on the gate monitor. A body dragged to another monitor is saved relative to the gate monitor's work area and brought back inside it.
- A larger kept body costs no more renderers than a small one; the cap of six stays.
- The `windows` mode's old rows stay unread; nothing migrates to `keptPlaces`.
- A portal that asks for more than the pane opens on the stage when looked at in the pane, as any wide body does today.

## Alternatives considered

- **Bring back `windows` mode's dragging for every widget.** The owner asked for one movable pane, and ADR-0039 removed that mode on purpose.
- **Save the lock state too.** A body found unlocked after a restart can be moved by a stray drag; starting locked is safer and costs one click.
- **Resizable kept bodies.** Not asked for; a portal's own `kept` size covers the larger pane without a size to save per body.
- **Raise the cap for every kept body.** Bodies with long lists would grow taller than the owner has seen them; asking per portal changes only the one that wants it.
