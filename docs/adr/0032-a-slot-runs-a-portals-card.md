# 0032. A slot may run its portal's own card

- Status: Accepted (2026-11-15, from the owner's testing-week finding 4; builds the slot window kind that decision 2 of [0030](0030-the-desktop-scene.md) reserved; does not apply in the `board` layout mode, which has no slots, by [0035](0035-the-desktop-board.md), Proposed 2026-11-16, since Rejected; on 2026-11-19 [0040](0040-one-list-for-what-sits-on-the-desktop.md) removes the slot count and the empty slots, so tiles are one list of up to 12)
- Date: 2026-11-15
- Deciders: Benny (owner: the Lights card gets a switch per room); the window model drafted by Claude from the code as built

## Context

A glance slot shows a bounded projection that core serves, drawn by the scene page under the read-only `scene` token. Nothing in a slot calls a portal ([0030](0030-the-desktop-scene.md), decisions 1 and 4; [`docs/design/desktop-scene.md`](../design/desktop-scene.md), section 5).

After a week of use the owner found the Lights card pointless as one line ("Lights on in 1 room, as last seen.") and asked for an on and off switch per room on it. A switch acts. Letting the scene page call actions would give one page the reach of every portal. ADR-0030 named the other way and reserved it: a portal's own page in a slot, in a window of its own under the portal's token, at about 24 MB of private working set each.

## Decision

1. **A fifth glance shape, `card`.** A portal declares it like any view: `scene.glance: [{ id, label, shape: 'card' }]` in its manifest (`packages/sdk/src/glance.ts`). It has no payload. Core's glance route answers the portal's state for it (`shape: 'card'`, `payload: null`) and nothing else, without asking the portal's `glance` hook; a portal that isn't ready answers the free line's state words, as for every shape. A `still` read for a card is 404.
2. **A card slot is a window.** For each slot on the rail whose chosen view is a `card`, the shell opens a slot window at the slot's rect: label `s-<slot index>`, `widget.html#/<plugin>?view=slot&card=<view>`, under a token with the single scope `plugin:<plugin>` (name `window:slot`). It is owned by the scene window, pinned to the desktop, opaque in the scene's iron until the card paints, shown without activation once its page has loaded or after 300 ms, and never resized by its page. The page draws the slot's frame (the portal's name, the state chip) and the portal's card in it; the plugin's UI module offers the card as `cards[<view>]` beside its default export. The scene page draws nothing in that slot's rect in the app.
3. **Its capability is one command.** Slot windows have their own capability file, `apps/desktop/src-tauri/capabilities/slot.json` (windows `s-*`), with exactly one command, `slot_expand()`. It opens the portal's body under its own slot, the same path as the slot's chevron (#472), and acts on nothing else. The shell reads the slot from the calling window's label and the portal from what it opened there, never from an argument. A slot window has no fit, drag, lock, page or window API, and `widget_label` keeps refusing it.
4. **Chosen by the owner, never by default.** A card is picked in the hub's slot picker like any view. No portal's card fills a slot by itself; a migration or a default never sets one. Silas suggesting one is a proposal (#148). The free line stays every portal's default view. Which slots hold a card is derived by core on every read of `GET /v1/layout` (`scene.cards`, one boolean per slot), from the manifests of the portals that are on: the stored setting keeps its shape, a portal switched off or a view it no longer declares opens no window, and the shell never reads a manifest.
5. **Its lifecycle is the scene's.** Slot windows open with the scene and are reconciled on every placement (open the missing, close the stale, move the kept). They close when core goes, when the scene reopens and when it falls back; they hide and show with the hotkey. After a browser-process crash a slot window comes back as a slot window with a fresh token, never as the hub. Each close revokes its token. A window that does not close when asked stays tracked, so no second window opens for its slot, and a token minted for a window that could not be built is revoked at once (#479).
6. **What holds.** The `scene` scope and the scene's capability gain nothing. A slot's footprint never changes with its content. A card's writes are the owner's action in the portal's own window, under the portal's token, audited as any widget's. The memory bar of ADR-0030 (372 MB private working set) holds with the scene, a focus window, the hub and one card slot.

## Consequences

- **One renderer per card slot.** Measured on 2026-11-15 in the dev shell with `apps/desktop/scripts/measure-tree.ps1 -RootPid`, at least 15 s after each change, on the landscape monitor. The Lights card ran against a local stand-in bridge with five invented rooms. Private working set of the whole tree, dev core from source included:

  | What was open                                    | Private working set |
  | ------------------------------------------------ | ------------------- |
  | The scene alone                                  | 191.8 MB            |
  | The scene and the Lights card in one slot        | 210.0 MB            |
  | The scene, the card and the hub screen           | 233.4 MB            |
  | The scene, the card and the Lights body under it | 233.8 MB            |

  So a card slot costs about 18 MB. The hub and a body never show together, so 233.8 MB is the most this layout reaches, under ADR-0030's bar of 372 MB.

- **A third desktop window kind** that the self-test and the label-based paths know: `reopen` sends `s-*` to the scene, the widget commands refuse it, and the self-test's `slotCard` stage checks the window's rect, its z-order, the hotkey, the expand path and the token's revoke.
- **The scene page cannot draw over a card,** since an owned window sits above its owner: anything on a card is the card's own, including its state words and its way into the body.
- **Revisit when** a second portal wants a card (each costs a renderer), or a card needs a size other than the slot's.

## Alternatives considered

- **A `switches` projection whose toggles ask the shell to act.** It adds a second, hidden action path outside core's audit of who called what.
- **Giving the `scene` scope the one action.** The scope then reaches a portal's writes, against [0026](0026-portals-talk-through-core.md) and ADR-0030 decision 4.
- **Switches only in the body under the slot.** That is what #472 gives every slot; the owner asked for them on the card.
