# 0073. Expand is offered only where it changes the console's shape

- Status: Accepted (2026-11-27: the owner's finding on the installed app, with the rule left to the builder)
- Date: 2026-11-27
- Deciders: Benny (owner: pressed Expand on a body, saw the console keep its shape, and asked for the full view at once); drafted by Claude from that finding and the code as built
- Amends: [0069](0069-the-desktop-grows-as-one.md), decision 2 (every body has an expand control) and decision 6 (what a portal's `wide` is for)

## Context

[0069](0069-the-desktop-grows-as-one.md) gave every body in the console's pane an Expand control that grows the console to the pane the body's `sizes.wide` asks for. A manifest's `wide` starts at 656 by 632, which is the pane the open console already has.

What the owner saw on 2026-11-27: one portal opened with part of its view folded and most of the pane empty. Expand laid the folded part open, and the console did not change shape. The portal's `wide` was 656 by 640, so the shell grew the console by 8 px, which nobody can see. The press bought nothing, and the full view had fitted the pane all along.

What is true in the code:

- A body learned that it may lay out for more room only from `useWidgetPage().page`, which is true only in the grown console. A body whose full view fits the pane had no way to show it there.
- The focus view did not know a portal's sizes, so it offered Expand to every body.

## Decision

1. **Expand only where it grows.** In the pane, a body's frame has the Expand control only when its portal's `sizes.wide` is wider or taller than the pane the open console has (656 by 632). A portal whose `wide` is no larger gets no control: a button that changes nothing is not offered. Amends decision 2 of 0069.
2. **A grown body always keeps its way back.** Shrink never depends on the rule above.
3. **A full view that fits the pane shows in the pane.** A body lays itself out by the room it has (its own width), not by whether the console is grown. `page` is for a layout that needs the grown room. A portal declares a `wide` larger than the pane only when its body has such a layout. Amends decision 6 of 0069.
4. **The page decides from the manifest.** `pnpm gen:plugins` writes each portal's `wide` beside its scene in `widgets.gen.ts`, and the focus view compares it with the pane's known size. The shell is not asked.

## Consequences

- WHOOP shows its whole view when it opens and has no Expand; its `wide` is the pane's own size.
- A portal whose `wide` is taller or wider than the pane keeps Expand, as before.
- On a short or narrow work area the shell may have less room to grow into than `wide` asks for, and Expand can still be offered where it grows little. Only the shell knows that room; asking it is left until someone sees it.
- A new portal's builder picks `wide` on purpose: the pane's size for a body that fits, larger only for a layout that needs it.

## Alternatives considered

- **Give the portal a larger `wide`,** so Expand does change the shape. Not taken: the view already fits the pane, and the owner asked not to press anything to see it.
- **Ask the shell whether growing would change its rectangle.** More exact on small screens, but it adds a round trip and Rust for a case nobody has seen.
