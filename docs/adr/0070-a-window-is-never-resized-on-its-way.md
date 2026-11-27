# 0070. A window is never resized on its way, and every block starts together

- Status: Accepted (2026-11-26: the owner's finding on the built desktop, and the ask to fix it); decisions 2 and 3 superseded by [0071](0071-tiles-keep-their-rows.md)
- Date: 2026-11-26
- Deciders: Benny (owner: saw the panes flash and stutter as they expanded); drafted by Claude from a recording and a probe of the installed app that day
- Supersedes in part: [0069](0069-the-desktop-grows-as-one.md) (decision 5: the stagger; decision 8: how the shell's windows follow the page)

## Context

The first build of [0069](0069-the-desktop-grows-as-one.md) flashed and stuttered whenever the console grew or shrank. A 60 Hz recording of the installed app, and a probe of the windows' order sampled every 1 to 2 ms, showed three causes:

- **The body flashed away.** The subclass that keeps the scene's windows under every app sent a window to the bottom on every change of position, moves that keep their place included. A body is a window the scene window owns, so on each frame of a move it dropped under its owner and was put back a few milliseconds later: 104 changes of order in one expand and shrink. While it was under, the console's panel, which lets about 4% through, covered it, so the pane read as blank.
- **The body stuttered.** The shell sized the body's web view on every frame. A web view lays its page out again at each size and paints a frame or more behind its window, on a clock of its own beside the page's.
- **Tiles ran over the console.** They were drawn above the panel, and each started up to 144 ms after it, so the panel's edge ran through the tiles that had not left yet.

## Decision

1. **A move keeps the stack.** The subclass leaves alone a move or a size that keeps its place in the z-order and activates nothing (`may_restack`). A raise, a change that may activate and an activation go to the bottom as before.
2. **A window is never resized on its way.** While it moves it has the smaller of its two sizes each way, its top-left where the spring has it, and it takes its end size when the move ends (`motion::riding`). So a body that grows rides up in its compact size and takes the grown pane when it lands; one that sinks takes the pane's size as it starts. What it does not cover of the moving pane is the console's surface, the body's own colour.
3. **A body hears its new place when its window has that size:** sinking, as the move starts; growing, when it ends. Its page lays out once for each expand or shrink.
4. **The shell steps on the desktop's frames** (`DwmFlush`), not on a timer of its own. A window whose top rises starts 16 ms late, because the page begins its move a frame after the shell says it, and a window ahead of the page would cover the console's strip.
5. **Every block starts together.** There is no stagger, and `wb:scene` carries `motion: { ms, seq }`. The spring, its length and its overshoot stay as [0069](0069-the-desktop-grows-as-one.md) set them.
6. **Tiles pass under the console.** They are outside the panel in the page, and the panel is above them.

The self-test's grow stage watches the body while the console grows and shrinks: never under the scene window, and no size but its two ends.

## Consequences

- The body stays visible and sharp through a move, and lays out once. A wide layout appears when the console has landed, about half a second after the press, not while it grows.
- While the console grows, the room the body has not reached yet is plain console surface.
- A card tile's window and a kept body follow the same rule, so one that changes size does so as it lands (growing) or as it leaves (shrinking).
- Blocks no longer land one after another.
- Any new call that moves a scene window must keep its place (`SWP_NOZORDER` with `SWP_NOACTIVATE`) unless it means to restack it.
- Revisit if the wide layout arriving at the end reads as a jump, or if a body needs to change its layout on the way.

## Alternatives considered

- **Only keep the stack right.** It ends the flash and nothing else: the body would still be laid out again every frame.
- **Take the grown size at once and uncover it with a window region.** The wide layout would be there from the first frame, but it needs a second thing set on every frame, in step with the page, on a window whose region the shell otherwise never sets while it is in the console.
- **Hide the body while the console moves.** Smooth, and the pane is blank for half a second, which is what was reported.
- **One window that draws the console and the bodies.** Turned down in [0069](0069-the-desktop-grows-as-one.md) for its security cost, which has not changed.
- **A shorter stagger.** Any delay lets the panel's edge pass a tile that has not left.
