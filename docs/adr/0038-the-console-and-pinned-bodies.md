# 0038. The console gate style, and bodies kept open on the desktop

- Status: Accepted for building (2026-11-18: the owner approved the direction from the mockup, asked for the build and for a body that stays open, and left the remaining calls to the run; decision 6's commands and the default in decision 1 wait for the owner's use)
- Date: 2026-11-18
- Deciders: Benny (owner: found the door, its shelf and the round body dated after using them, approved the console mockup, and asked that a body such as Weight can stay open); drafted by Claude from that conversation and `docs/design/desktop-console.md`
- Amends: [0030](0030-the-scene-window-model.md) (decision 2, one focus window; decision 5, the scene's capability file), for the `console` style only

## Context

The desktop scene (ADR-0030) has two gate styles, `door` and `classic`. Both draw a painted gate, a bounded belt of orbs and one portal's body at a time inside or beside the gate. After using the door with nine portals, the owner found that it still reads as decoration around a little information, that a list inside a round gate is clipped, that colour is spent on ornament, and that the shelf grows with every portal (`docs/design/desktop-console.md`, section 1). The owner approved a different direction from a working mockup and added one need the mockup did not have: a body the owner always wants to see stays open on the desktop.

What is true today:

- The gate style is a setting in core (`scene.gate.style`, `door` or `classic`), read by the shell through `GET /v1/layout`, and anything unknown reads as `door`.
- The shell computes every rectangle of the scene and the window's region, and answers them to the scene page. The page runs under a read-only `scene` token and may call six shell commands.
- One portal's body shows at a time: the focus window, a widget window under `plugin:<id>`. Card slots (ADR-0032) are further portal windows, one per slot.
- In `windows` mode a widget window may call `widget_lock` for itself, and the shell saves the lock in core.
- Every plugin passes `family="glass"` to its frame. The design system has two families, `glass` and `panel`.
- ADR-0035 (Proposed) answers "every body out at once" with a third layout mode, `board`. None of it is built.

## Decision

1. **A third gate style, `console`.** `scene.gate.style` accepts `console`. In it the scene is a status strip, a row of tiles (the glance slots), and, while open, a rail with a row per portal and a pane (`docs/design/desktop-console.md`). `door` and `classic` are unchanged, and `door` stays the default until the owner has used the console and says so.
2. **What gives way in `console` style only:** decisions 3 (orbs) and 7 (the mood, and the owner's renders as the art) of `docs/design/desktop-scene.md`. The belt's limit does not bound the rail, the collection panel is not used, and no art slot is drawn. Everything else that page fixes holds.
3. **Geometry stays the shell's.** One pure function places the console; the answer to the page gains a `console` part beside `door`. The window region is rectangles only.
4. **The scene's capability gains two commands:** `scene_console(open)`, which opens and closes the console's body (shell state, forgotten on a restart, like the focus), and `scene_bar()`, which shows the command bar. Neither reads or writes core, and neither gives the scene page anything it could not already show: the bar keeps its own window and its own `commands` token.
5. **A body in the pane is the focus window** with a new place, `pane`. One at a time, under its own token, as today.
6. **Pinned bodies.** In `console` style the owner may keep up to six portals' bodies open. Each is a widget window under its own `plugin:<id>` token with a new place, `pin`, placed by the shell beside the console and never dragged. The list is a new scene part in core, `pinned`: ordered ids, no duplicates, at most six, each the id of a known plugin. It is written only by the owner's action: the hub (the admin route that writes the other parts) or the body's own pin control, through a new widget command, `widget_pin(pinned)`, which acts on the calling window's own portal only and which the shell saves, as it saves a lock. A pinned portal has one window: it is not also opened in the pane.
7. **A third family, `console`,** in the design system, and a way for the page that shows a body to set its family: the frame reads an override first, and the widget page sets it to `console` for the places `pane` and `pin`.
8. **What holds.** No new scope and no wider token: the scene page stays read-only, a body runs only its own portal's code, and portals reach each other only through core. Windows stay tool windows at the bottom of the z-order and take no focus from the owner's app. Animated parts stop under reduced motion. Health, money, errors and anything urgent stay plain.

## Consequences

- The desktop can look like one instrument, and a twentieth portal changes nothing but the rail's scroll.
- Several portals' bodies can be on the desktop at once in scene mode, which costs one renderer each (about 34 MB a widget window on the private metrics, ADR-0010); the cap of six bounds it.
- The shell gains a second multi-window path beside card slots (reconciling pinned windows against the saved list), with its own tests and self-test branch.
- A widget window gains one more command. A portal's page could pin or unpin its own body without a click from the owner; it cannot pin another portal, cannot exceed the cap, and gains no data by it. The hub's page shows the list, so a pin the owner did not make is visible and undone in one click.
- Pinned bodies answer, for the console, the need ADR-0035 answers with a `board` mode. ADR-0035 stays Proposed and its issues stay as they are: whether the board is still wanted is the owner's call.
- Two issues written for the door (#655, a body takes the gate's whole disc; #684, the gate's board shows Red Light's bulbs) do not apply in `console` style. They stay open for the door.

## Alternatives considered

- **Restyle the door.** The round crown, the shelf and the art are the door; removing them leaves the console. Keeping both as styles costs one branch in the shell and the page.
- **Build the board mode (ADR-0035) instead of pins.** It puts every body out at once and needs a third layout mode, its own geometry and hide and show. The owner's words were about the bodies they always want to see, which is a list the owner picks.
- **Keep pins in the shell only.** They would be lost on a restart, which is the opposite of what was asked.
- **Let the scene page write the pinned list.** It would need a write scope on a page that today can only read; a body's own window and the hub can already act for the owner.
- **A translucent material with the desktop blurred behind it.** It may suit the look, but it needs a spike on tool windows at the bottom of the z-order; the family's surfaces are near-opaque so nothing depends on it.
