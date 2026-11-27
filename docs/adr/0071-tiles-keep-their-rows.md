# 0071. A tile keeps its row, and a growing body turns wide as the console arrives

- Status: Accepted (2026-11-26: the owner's finding on the built desktop, and the ask for a calmer move)
- Date: 2026-11-26
- Deciders: Benny (owner: saw the tiles cross each other and the pane pop as the console grew, asked for a calmer move and left the rule to the builder); drafted by Claude from a recording and a probe of the installed app that day
- Supersedes in part: [0069](0069-the-desktop-grows-as-one.md) (decision 4: how the shelves over a grown console are filled) and [0070](0070-a-window-is-never-resized-on-its-way.md) (decisions 2 and 3: when a growing window takes its size, and when its body hears it)

## Context

A 60 fps recording and a window probe of the installed app after [0070](0070-a-window-is-never-resized-on-its-way.md), on a portrait screen 1440 logical px wide (a band of four 288 px columns, the console on three and one free beside it) with seven one-column tiles, showed three seams:

- **Tiles crossed each other.** Over the open console the tiles are rows of three, two and two, from the bottom. Grown four columns wide, the console made the rule pack them as four and three, so tiles changed rows on the way: the fourth left row two for the end of row one while the fifth crossed to the start of row two.
- **The pane popped.** A growing body kept its compact size until the move's end (536 ms), but the console is at its place from about 0.4 of the time, where the spring first passes 1. For about 300 ms the grown console showed the compact body in a corner of an empty pane, then the wide layout appeared at once.
- **The prompt is narrower.** The prompt row's window stays 880 wide while the console above it grows to 1176, so the grown console stands past its right end.

## Decision

1. **A tile keeps its row.** A row of tiles over the console is chosen for the console's own three columns (`grid::CONSOLE_COLS`) however wide the console is now, and a grown console's wider shelf only stretches it: its tiles share the whole width in proportion, gutters kept, as before. So growing or shrinking the console never moves a tile to another row or to another place in its row: the tiles only rise and widen. Shelves beside the console are filled as before (`grid::pack`).
2. **Unless those rows no longer fit.** When the rows kept this way cannot all be placed (rows of three make a taller stack, which may not fit under the band's top), or some of them would go beside the console where rows chosen for the whole shelf all fit over it, the tiles are packed as [0069](0069-the-desktop-grows-as-one.md) packs them, with rows chosen for the whole shelf. Only when neither fits is the last tile left out.
3. **A growing window takes its end size as the console arrives.** Each way, a width or height that grows keeps its start size until the spring first reaches its place (`motion::arrival`, at 0.4055 of the time), then is its end size for the rest of the move; one that shrinks is its end size from the start, as before. Its top-left still follows the spring (`motion::riding`). A window still has only its two sizes and is resized once.
4. **A growing body hears it grew on that frame** (`tell_waiting`, once the stepper's frame that gives its window the grown size has landed), not at the move's end. A sinking body still hears first, as the move starts. Its page lays out once each way.

The self-test's grow stage keeps its promise: never under the scene window, and no size but the two ends.

## Consequences

- On the measured screen the tiles rise and widen in their rows as the console grows, and sink and narrow the same way as it shrinks: none crosses another.
- The wide layout comes in as the grown console first reaches its place, about 230 ms after the press, and the rest of the spring carries the body in its wide layout. While the pane is past its place (up to 6 px) what the window does not cover is the console's surface, as before.
- In the move's last 24 ms the spring comes back under its place by under 0.18% of the travel, so a grown window can stand that far past the pane the page draws: under the panel's 1 px border on the measured screen, about 2 px on the widest grown pane, for a frame or two.
- A grown console tall enough to leave one row fewer still packs its tiles in rows of its whole width, and there tiles still change rows on the way. Revisit if that case is common.
- The prompt row still keeps the open console's width while the console is grown. Making it the console's width means the stepper moving and resizing the prompt's window, which bar.rs places itself (on every placement and on every change of its page's title) with a rounded region it sets for each size; that is a change of its own. Closed by #1295: the row is the console's width, grown or not, by this record's two-size rule ([desktop-console.md](../design/desktop-console.md), section 17).
- Revisit if the 200 ms of plain console surface before the wide layout still reads as a pop.

## Alternatives considered

- **A fade instead of a slide.** Not taken: blocks would vanish and reappear, and the desktop would stop reading as one piece.
- **Take the grown size at once, uncovered by a window region set on every frame.** Not taken: a second per-frame mechanism beside the stepper, as [0070](0070-a-window-is-never-resized-on-its-way.md) found. Revisit if the 200 ms of plain surface still reads as a pop.
- **Rows always chosen for three columns, with no fallback.** Simpler, but a grown console with room for only two rows would leave out tiles that fit there today.
