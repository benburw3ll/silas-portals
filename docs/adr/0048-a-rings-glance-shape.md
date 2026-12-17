# 0048. A sixth glance shape: rings

- Status: Accepted (2026-11-20, from the owner's finding on the WHOOP tile; amends the shape list of [0030](0030-the-desktop-scene.md), decision 4, and [0032](0032-a-slot-runs-a-portals-card.md), decision 1)
- Date: 2026-11-20
- Deciders: Benny (owner: WHOOP's tile should show sleep, recovery and strain as rings); the shape drafted by Claude

## Context

The owner found the WHOOP tile pointless: its free line is the daily line, which said "WHOOP data refreshed." every day. They asked for the rings WHOOP's own app shows (sleep, recovery, strain), refreshed without a noticeable cost.

The five shapes don't draw that. A `line` is one value; a `graph` is one sparkline; a `card` (ADR-0032) would draw it but costs a renderer (about 18 MB) for something that only reads. The scores are already stored: `whoop.fetch` keeps a snapshot every 15 minutes and sends `whoop.updated`.

## Decision

1. **A sixth shape, `rings`,** in `packages/sdk/src/glance.ts`: up to three rings (`MAX_GLANCE_RINGS`, more are cut), each a label, a value as text, a fraction from 0 to 1 (clamped; null draws an empty ring) and a tone. Text is cut as every payload's is. No rings reads as empty ("No scores yet").
2. **It is a projection like the others:** built by the portal's `glance` hook from its own stored data, drawn by the scene page (`GlanceRings` in `packages/ui`), no control, no window. It redraws on `core.glanceChanged`, which the portal's `<id>.updated` sends, and the scene's 5-minute safety net.
3. **WHOOP declares one** (`rings`, "Sleep, recovery and strain"): sleep performance in WHOOP's bands (good from 85, warn from 70), recovery in v0.1's zones (good from 67, warn from 34), day strain out of 21 in `info`. It reads the snapshot only, never WHOOP; while a fetch fails it shows the last good scores, as the body does.
   - Added 2026-12-16, at the owner's ask: a `rings` payload may carry a `note`, one short fact that isn't a score, drawn beside the portal's name in the tile's top row, where a ready tile has nothing else. It takes no room from the rings, and is cut, never wrapped. WHOOP's is the 7-day average bedtime and how it moved from the week before ("Avg bedtime 11:42 PM, 25m earlier").
4. **Never a default,** as ADR-0032 decision 4 says of a card: the free line stays first, and the owner picks the view on the hub's Desktop page (or `cli layout scene set slots`).

## Consequences

- No new renderer, window, scope or poll: the tile costs one more stored-snapshot read per `whoop.updated`.
- A tile's body is about 40 px tall in the 80 px console tile, so three rings with their value and label beside them is the limit; a fourth would not fit, which is why the cap is three.
- Any portal with two or three scores (a sleep score, a budget used) can use it.
- **Revisit when** a portal wants more than three rings, or the tile's height changes.

## Alternatives considered

- **A WHOOP card (ADR-0032):** the same picture for about 18 MB more and the portal's code in a window, for a view with no control.
- **Three numbers in the free line:** readable, but not the rings the owner asked for; the daily line now says them in words instead ("Sleep 88%, recovery 64%, strain 9.1.").
