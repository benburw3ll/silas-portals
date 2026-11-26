# 0038. The console gate style, and bodies kept open on the desktop

- Status: Accepted for building (2026-11-18: the owner approved the direction from the mockup, asked for the build and for a body that stays open, and left the remaining calls to the run; changed the same night after the design's security review, before anything of decision 6 was built: decisions 4 and 6; the default in decision 1 waits for the owner's use; on 2026-11-19 [0039](0039-the-console-is-the-only-desktop.md) makes the console the only style, so decision 1's `door` default and decision 2's "console style only" no longer apply, and [0040](0040-one-list-for-what-sits-on-the-desktop.md) changes decision 6 to six kept bodies in the portal order, with a kept portal's tile hidden; on 2026-11-21 [0049](0049-the-prompt-is-a-row-of-the-console.md) narrows decision 4: the command bar is the prompt, a row at the console's foot that is always there, and `scene_bar` gives it the focus; on 2026-11-26 [0069](0069-the-desktop-grows-as-one.md) puts kept bodies in one grid with the tiles, in place of decision 6's row beside the console, and replaces decision 8's motion rule)
- Date: 2026-11-18
- Deciders: Benny (owner: found the door, its shelf and the round body dated after using them, approved the console mockup, and asked that a body such as Weight can stay open); drafted by Claude from that conversation and `docs/design/desktop-console.md`
- Amends: [0030](0030-the-desktop-scene.md) (decision 2, one focus window; decision 5, the scene's capability file; decision 8, the memory bar), for the `console` style only

## Context

The desktop scene (ADR-0030) has two gate styles, `door` and `classic`. Both draw a painted gate, a bounded belt of orbs and one portal's body at a time inside or beside the gate. After using the door with nine portals, the owner found that it still reads as decoration around a little information, that a list inside a round gate is clipped, that colour is spent on ornament, and that the shelf grows with every portal (`docs/design/desktop-console.md`, section 1). The owner approved a different direction from a working mockup and added one need the mockup did not have: a body the owner always wants to see stays open on the desktop.

What is true today:

- The gate style is a setting in core (`scene.gate.style`, `door` or `classic`), read by the shell through `GET /v1/layout`, and anything unknown reads as `door`.
- The shell computes every rectangle of the scene and the window's region, and answers them to the scene page. The page runs under a read-only `scene` token and may call six shell commands.
- One portal's body shows at a time: the focus window, a widget window labelled `w-<portal>` under `plugin:<id>`. Card slots (ADR-0032) are further portal windows, one per slot.
- A widget window's commands find their caller by the window's label, which the shell sets, never by anything the page sends. In `windows` mode a widget window may call `widget_lock` for itself, and the shell saves the lock in core with its own credential (`PUT /v1/layout/<widget>/lock`).
- The command bar opens focused and on top from its hotkey; no page can ask for it.
- Every plugin passes `family="glass"` to its frame. The design system has two families, `glass` and `panel`.
- ADR-0035 (Proposed) answers "every body out at once" with a third layout mode, `board`. None of it is built.

## Decision

1. **A third gate style, `console`.** `scene.gate.style` accepts `console`. In it the scene is a status strip, a row of tiles (the glance slots), and, while open, a rail with a row per portal and a pane (`docs/design/desktop-console.md`). `door` and `classic` are unchanged, and `door` stays the default until the owner has used the console and says so.
2. **What gives way in `console` style only:** decisions 3 (orbs) and 7 (the mood, and the owner's renders as the art) of `docs/design/desktop-scene.md`. The belt's limit does not bound the rail, the collection panel is not used, and no art slot is drawn. Everything else that page fixes holds.
3. **Geometry stays the shell's.** One pure function places the console; the answer to the page gains a `console` part beside `door`. The window region is rectangles only.
4. **The scene's capability gains two commands:** `scene_console(open)`, which opens and closes the console's body (shell state, forgotten on a restart, like the focus), and `scene_bar()`, which shows the command bar. `scene_bar` only opens the bar, never closes it, and is refused unless the scene window is the foreground window, so the page cannot take the keyboard from the owner's app without the owner's click. Neither reads or writes core, and neither gives the scene page anything it could not already show: the bar keeps its own window and its own `commands` token.
5. **A body in the pane is the focus window** with a new place, `pane`. One at a time, under its own token, as today.
6. **Bodies kept open.** In `console` style the owner may keep up to four portals' bodies open.
   - **The windows.** Each is a widget window under its own `plugin:<id>` token with a new place, `kept`, owned by the scene window, placed by the shell beside the console. It is never dragged or locked, its size and place are never saved, and it is never larger than the pane.
   - **The list** is a new scene part in core, `kept`: ordered ids, no duplicates, at most four. It changes one portal at a time through one admin route, `PUT /v1/layout/<portal>/kept`, where core enforces the cap and the id, so the hub and the shell cannot overwrite each other's change.
   - **Who changes it.** Only the owner's action: the hub, or the body's own control through a new widget command, `widget_keep(kept)`. The command acts on the calling window's own portal only and is refused unless the scene is on, the style is `console` and the caller is the body in the pane or a kept body.
   - **One window per portal.** A kept portal is not also opened in the pane or under a slot.
   - **Lifetime.** Kept windows close and come back with the scene's other windows: when core goes and returns, on a restart, with the hotkey that hides the scene, and on a fall back to `windows` mode, where none is open.
   - **The word** is "kept open", not "pinned": a widget's pin is its lock.
7. **A third family, `console`,** in the design system, and a way for the page that shows a body to set its family: the frame reads an override first, and the widget page sets it to `console` for the places `pane` and `kept`.
8. **What holds.** No new scope and no wider token: the scene page stays read-only, a body runs only its own portal's code, and portals reach each other only through core. Windows stay tool windows at the bottom of the z-order and take no focus from the owner's app. Animated parts stop under reduced motion. Health, money, errors and anything urgent stay plain.

## Consequences

- The desktop can look like one instrument, and a twentieth portal changes nothing but the rail's scroll.
- Several portals' bodies can be on the desktop at once in scene mode. Each costs one renderer, about a widget window's (ADR-0010). ADR-0030's memory bar (decision 8) is for the scene with nothing kept open; each kept body adds to it by the owner's choice, and the cap of four bounds it.
- The shell gains a second multi-window path beside card slots: kept windows reconciled against the saved list, with their own branch wherever a widget window is fitted, placed, dragged, locked, reopened after a crash, forgotten or hidden.
- A widget window gains one more command. A portal's page that is already in the pane or kept open could keep itself open, or let itself go, without the owner's click. It cannot keep another portal open, cannot pass the cap, cannot grow past the pane's size and gains no data by it. The hub's page shows the list, so a body the owner did not keep open is visible and gone in one click.
- Bodies kept open answer, for the console, the need ADR-0035 answers with a `board` mode. ADR-0035 stays Proposed and its issues stay as they are: whether the board is still wanted is the owner's call.
- Two issues written for the door (#655, a body takes the gate's whole disc; #684, the gate's board shows Red Light's bulbs) do not apply in `console` style. They stay open for the door.

## Alternatives considered

- **Restyle the door.** The round crown, the shelf and the art are the door; removing them leaves the console. Keeping both as styles costs one branch in the shell and the page.
- **Build the board mode (ADR-0035) instead.** It puts every body out at once and needs a third layout mode, its own geometry and hide and show. The owner's words were about the bodies they always want to see, which is a list the owner picks.
- **Keep the list in the shell only.** It would be lost on a restart, which is the opposite of what was asked.
- **Write the list as one scene part, like the belt.** The hub and the shell would each replace the whole list from their own copy, and one could undo the other; one route per portal has no such race.
- **Let the scene page write the list.** It would need a write scope on a page that today can only read; a body's own window and the hub can already act for the owner.
- **Let the page toggle the command bar freely.** The bar opens focused and on top, so a page could take the keyboard at any moment; opening only while the scene has the foreground ties it to the owner's click.
- **A translucent material with the desktop blurred behind it.** It may suit the look, but it needs a spike on tool windows at the bottom of the z-order; the family's surfaces are near-opaque so nothing depends on it.
