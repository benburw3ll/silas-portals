# 0069. A portal lives in the console, and the desktop grows and falls as one

- Status: Accepted (2026-11-26: the owner's answers, and the ask to build them); superseded in part by [0070](0070-a-window-is-never-resized-on-its-way.md) and [0071](0071-tiles-keep-their-rows.md); amended in part by [0073](0073-expand-only-when-it-grows.md) (decisions 2 and 6)
- Date: 2026-11-26
- Deciders: Benny (owner: walked the desktop on 2026-11-26, asked for it to grow as one and for the tiles to fall into place, and answered ten questions that day); drafted by Claude from those answers and the code as built
- Supersedes in part: [0030](0030-the-desktop-scene.md) (the stage as a body's place), [0031](0031-the-hub-screen.md) (a portal's page on the hub screen), [0038](0038-the-console-and-pinned-bodies.md) (decision 6: where kept bodies sit; decision 8: motion only stops under reduced motion), [0040](0040-one-list-for-what-sits-on-the-desktop.md) (rows of three, the four-row cap) and [0046](0046-a-kept-body-can-be-moved.md) (decision 3: the flow ignores placed bodies)
- Amends: [0039](0039-the-console-is-the-only-desktop.md), decision 4 (the focus places)

## Context

One portal can be in four places today, each with its own size and buttons: the console's pane, the stage (a floating window for a body measured wider than the pane), the hub screen (the expand button's "full page") and a kept window beside the console. Nothing moves between them: every change is a cut.

What the owner saw on 2026-11-26:

- Two bodies opened from the console left it every time. The shell measured them at about 1.6 and 1.9 times the pane's width and moved them to the stage. "Bring it back" returned one to the pane, and half a second later it was moved out again.
- The expand button put the body on a large separate panel, left the pane blank under it and moved no tile.
- One tile sat alone on the top row. Closing the console dropped every tile a quarter of the screen in one jump. Kept bodies stood apart from the tiles, on their own gaps.
- Expanded, one body was a thin column in an empty panel and another one column stretched edge to edge. Only the to-do list changed its layout for the room.

What is true in the code:

- The scene window covers the gate monitor's work area and draws the console and the tiles; its window region is the tiles and the panel. A body is a window of its own under its portal's token (the focus window, ADR-0030 decision 2), and so is each kept body and each card tile (ADR-0032). The shell computes every rectangle (`place_console`, `place_kept`).
- Nothing says how big a body is meant to be. A body sets a width on its own frame, and in the pane that width is overridden, so the measure the shell acts on is the content's narrowest width: one line that never wraps sets it.
- The console's only motion is a 160 ms fade.

## Decision

1. **Three places.** A portal's body is in the console's pane, in the grown console, or kept open. The stage goes: no body is moved out of the console because of its size. The hub screen stays the hub's own surface and is no longer a body's page. Supersedes the stage of ADR-0030 and #695, "Open the full page" of ADR-0031 and #468, and ADR-0039's list of focus places, which becomes `pane`, `grown` and `kept` (`slot` and `stage` only exist before the console is placed).
2. **Expanding grows the console.** The body's expand control grows the console itself, rail and pane together, up into the art and to the right, to the pane the body's wide layout asks for (decision 6). It is one surface: no second panel, and the pane is never blank. The body stays the same window, never reloaded, so it keeps its state. Shrinking sinks the console back to the size it had. Closing the body or the console shrinks first.
3. **The art comes first.** The desktop is a band at the bottom of the work area. It reaches into the art only while a portal is expanded, and gives the room back when it shrinks.
4. **One grid.** The band is columns a third of the console's width (288 at full width) with 8 px gutters, from the console's left edge to the right while a whole column fits. The console is three columns at the bottom left, and more while grown. Tiles (one or two columns wide, 80 tall) and kept bodies (two columns, or the whole columns that hold a larger one, as tall as their content in whole rows of 88) are blocks, packed by one pure rule:
   - Kept bodies first, in the portal order: each at the lowest place its columns are free, the leftmost on a tie.
   - Then tiles, in the portal order, a shelf at a time. A shelf is a run of free columns side by side at one level, each resting on the floor, the console or a block. The shelves over the console come first, the lowest first; the columns beside it are used only when there is no room left over it, as when it is grown to the top. A shelf is filled from the left. When the next tile does not fit what is left of it, the next one that does is taken first. A shelf that would end ragged is widened to its full width, and the last two rows share their tiles so none stands alone. No row is ragged.
   - A block with no room is left out, last first, as today; the last tile shown stands in for the tiles left out.
   - **A body the owner placed** (ADR-0046), or has unlocked to move, never moves. Its rectangle is taken: tiles and the other bodies pack around it and never under it. The console grows as if it were not there; an overlap with a placed body stays the owner's choice.
   - The rule runs again whenever the console opens, closes, grows or shrinks, a tile or a body is added or let go, or the screen changes, and every block moves to its new place. Supersedes ADR-0040's rows of three and its four-row cap (the screen is the cap; twelve tiles and six bodies stay the most core answers), ADR-0038's row beside the console with its 16 px gap, and ADR-0046's "as if the placed ones were not there".
5. **Showy motion.** Every move takes 520 ms on one spring, `p(x) = 1 − e^(−ζΩx)·(cos(Ω_d·x) + (ζΩ/Ω_d)·sin(Ω_d·x))` with `x` the share of the time, ζ 0.68, Ω 7.8 and Ω_d = Ω·√(1 − ζ²): it passes its place at 0.4 of the time, is furthest past it at 0.55 and has settled at the end. The overshoot is 5.4% of the travel and never more than 6 px, so a block never crosses the 8 px gutter into its neighbour, and a surface never shrinks below its own least size. Blocks start 24 ms apart in the grid's order, at most 144 ms late, so they land one after another. These are starting values, tuned by eye. Under reduced motion (Windows' animation setting) nothing slides: every block and the console are at the same end places at once. It replaces the 160 ms fade and the design page's "no slide" rule; the red chip's pulse is unchanged.
6. **A size contract for every portal.** A portal with a body declares `sizes` in its manifest: `compact` (the least width its body lays out at, at most the pane's 656: the pane and a kept body), `wide` (the pane it asks for while the console is grown, 656 to 1600 wide and 632 to 1000 tall) and `tile` (1 or 2 columns). `pnpm check` refuses a portal with a body and no `sizes`, and `pnpm new:plugin` writes one. The shell gives a grown console the whole columns that hold `wide`, inside the work area. A body that still measures wider than the room it has is fitted where it is, scrolling sideways inside the pane, and logged with its id and width. It is never moved out. A manifest's `kept` (ADR-0046) stays a field of its own: it is a cap on one kept body, not a layout.
7. **A tile click opens its portal in the console,** as its rail row does (#1072).
8. **How the windows move together: several windows, moved in step by the shell.** The window kinds stay as they are. The scene page animates what it draws (the panel, the rail, the tiles) with the spring of decision 5. The shell steps every window it owns (the body in the pane, a card tile's window, each kept body) along the same spring on a timer, from the rectangle it had to the one the plan gives. The shell's `wb:scene` event starts both: it carries the new rectangles and `motion: { ms, stagger, seq }`, with `ms` 0 for a jump. While anything moves, the scene window's region is the box around the start and the end, and it is tightened to the end's rectangles when the move is over. Each side has the spring as one small function with the same pinned samples in its tests.

## Consequences

- A body's buttons, size and place are the same wherever it was opened from, and nothing leaves the console by itself. `to_stage`, the "grew wider" notice and "Bring it back" go.
- Every portal carries three numbers that a check holds, so a new portal cannot ship a body nobody sized. A body that outgrows its `compact` width shows a sideways scroll in the pane until it is fixed, and the log names it.
- Kept bodies become whole columns wide and fill them, so their edges line up with the tiles and the console. A body that was narrower than two columns gets wider.
- Tiles change width with what shares their shelf, and fall into the columns beside the grown console when there is no room left over it. A glance view has to read well from 288 px to the console's width.
- While the console is grown there may be no room for some tiles and bodies: they are left out until it shrinks.
- The shell gains a stepper: for about half a second per change it moves a handful of windows every frame, and the body's window is resized every frame while the console grows. ADR-0030's idle budget is untouched (nothing moves while nothing changes), and no renderer is added (ADR-0010).
- The page and the shell each run the spring on their own clock, so a window can lead or trail what is drawn under it by a frame. If that shows, the fix is the shell's start delay, not a second mechanism.
- The region is loose for half a second per change: a click on the art inside the moving box reaches the scene, which ignores it.
- Revisit if the owner finds the motion too much (the values are in one place on each side), or if a portal needs a place outside the console again.

## Alternatives considered

- **One scene window that draws the tiles, the console and the bodies.** Everything would animate in one compositor, in perfect step, with one renderer. But a body runs its portal's own code under its own token, and the scene page is read-only by design (ADR-0030, decisions 2 and 4): bodies inside it would need frames with their own tokens and a new boundary to prove, and every body would be rebuilt. Not taken: the cost is a security redesign for a half-second of smoother motion.
- **Animate only what the scene draws, and jump the windows.** Cheapest, but the body would cut to its new size while the console grows around it, which is the seam the owner asked to remove.
- **Keep the stage for bodies that really are too wide.** It keeps two homes for one body and the ping-pong that follows a wrong measure. A declared size and a fit in place make the stage unnecessary.
- **Scale an over-wide body down to fit.** Everything stays visible, but at 1.9 times the pane's width the text would be half size. A sideways scroll keeps it readable and makes the fault plain.
- **Free-form packing (blocks at any pixel).** Without shared columns, edges never line up and "no ragged row" cannot be stated. Whole columns cost some stretch on tiles and kept bodies.
- **Fold `kept` into `sizes`.** It would rename a public manifest field for one user, for no gain.
- **A plain ease-out with no overshoot.** It is what the owner called not showy enough.
