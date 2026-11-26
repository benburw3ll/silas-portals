# 0031. The hub screen: the hub opens on its own surface beside the gate

- Status: Accepted (2026-11-14, from the owner's testing-week finding; supersedes decision 3 of [0030](0030-the-desktop-scene.md) and narrows its decisions 6 and 8; in the `board` layout mode, and in `scene` mode when the owner sets `scene.entry` to `window`, decision 2 is replaced by the large hub window of [0035](0035-the-desktop-board.md), Proposed 2026-11-16, since Rejected; on 2026-11-26 #1279 narrows point 6: while the scene is on and core is up, the tray and a second launch open the hub screen, and the plain hub stays for a scene that is off, a core that is down or a hub screen that can't open; and [0069](0069-the-desktop-grows-as-one.md) ends the hub screen's use as a portal's page, and it stays the hub's own surface)
- Date: 2026-11-14
- Deciders: Benny (owner: the hub gets its own large surface, and a portal's page pops out onto it); the placement and the window model drafted by Claude from the code as built

## Context

[ADR-0030](0030-the-desktop-scene.md) put the hub's pages inside the gate's ring: about 495 logical px across at the cap, with a "fallback form" over the whole work area for a page that could not fit. After a week of use (2026-11-09 to 2026-11-14) the owner found the hub in the ring far too small for every page, and asked for a separate, much larger surface, which a portal's full page can use too.

The design page ([`docs/design/desktop-scene.md`](../design/desktop-scene.md)) had rejected "a separate full-size dashboard rectangle" in its decision 2 and put the hub inside the gate in its decision 6, both on 2026-11-08. The owner changed both on 2026-11-14.

The mechanism already exists. The fallback form is the same hub window, owned by the scene window, with no region, moved in under 10 ms (ADR-0030's spike). Only where it goes, and when, changes.

## Decision

1. **The hub screen** is one rectangle on the gate monitor, computed by the shell (`ScenePlan.screen` in `apps/desktop/src-tauri/src/layout.rs`, sent to the scene page as `screen`). It sits below the slot rail with 24 logical px of clearance (from the work area's top when there are no slots), and 24 px inside the work area's other edges.
   - It takes the free area right of the orb zone (the zone with its labels) when that is at least 960 by 600 logical px, bottom-aligned and flush beside the zone.
   - Else the free area above the orb zone when that is, flush with the zone's left edge and 24 px above it.
   - Else the whole area below the rail, and then it covers the gate and the orbs.
   - It is capped at 1440 by 960. On the owner's two monitors (2560 by 1440 at 100%, 2160 by 3840 portrait at 150%) it covers nothing: beside the zone on the first, above it on the second.
2. **The hub opens on it.** Entering opens the hub window at the screen's rect, rectangular, opaque in the panel's colour (with no region it takes every click on it, so it is never an invisible window while its page loads), with no window region: label `hub`, an `admin` token, `hub.html#/<page>?scene=1`, owned by the scene window, pinned like every desktop window, shown without taking the focus until the owner clicks into it or entered from the keyboard, and shown once its page has loaded or after 300 ms. The ring no longer swells for the hub; it swells only for a body inside it (#436).
3. **The fallback form is gone.** Every hub page, the Design page included, opens on the screen in the plain hub's layout. `scene_enter` loses its `fallback` argument.
4. **Leaving is unchanged.** Escape and the close control call `hub_leave`, and the shell also leaves when the hub window loses the activation. That needs it to have had the activation: opened by the mouse, the hub is shown without it, so a click into another app before any click into the hub leaves the hub open behind that app until the owner comes back to it (as the in-ring hub did). Leaving closes the window (its token is revoked on close), and the scene is as it was. Two things stay the owner's open call, a `Decide:` draft on the Project: whether the screen should instead replace the scene while it is open, and whether a click away should close it. This ADR records the behaviour as built; each alternative is a small shell change.
5. **One thing on the screen.** The hub and a portal's page (#468) never show together: opening one closes the other. A body in the ring and the hub never show together either, as before, and opening the hub closes the collection. The screen may overlap the collection's place because the two never show together.
6. **What holds from ADR-0030:** the scene window, its `scene` token and scope, and its capability (minus the argument above); the focus window as a widget window under `plugin:<id>`; the owner relation that keeps the scene below its owned windows and all of them below every other app; `hub_leave` as the hub page's one command; the plain hub window from the tray as the recovery route; the behaviour while core is down; the memory bar.

## Consequences

- **Easier:** the hub's pages need no one-column variant and the Design page needs no special case; the in-ring hub's region and swell code is gone from the shell and the scene page.
- **One more rect** to keep inside the work area at every scale. The layout tests check it at 100%, 125% and 150% with the taskbar on any side, and the self-test's `hubScreen` stage checks the real window against it.
- **On a small work area** (1920 by 1080 at 150%, or the landscape monitor at 150%) the screen covers the gate and the orbs, so leaving must always be possible from the screen itself: the close control and Escape are on every page, and clicking another app leaves too.
- **Revisit when** the owner settles the open call in decision 4, or a portal page (#468) needs a different size than the hub.

## Alternatives considered

- **Keep the hub in the ring with a larger cap.** The cap is at most 1.5, about 670 px inside the ring: still a column.
- **Always use the whole work area.** It covers the slots and the gate for no gain on a large monitor.
- **A normal top-level hub window, as the tray opens.** It loses the scene's look, takes a taskbar entry and sits above other apps. It stays the recovery route.
