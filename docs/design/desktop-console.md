# The desktop console

**As built** (#703, 2026-11-20): section 15 lists where the console differs from this plan.

What the desktop looks like (O22): one quiet instrument, the console, which since 2026-11-19 is the desktop's only look ([ADR-0039](../adr/0039-the-console-is-the-only-desktop.md)). The owner approved the direction on 2026-11-18 from a working mockup, [`console-concept.html`](console-concept.html) (open it in a browser: every number in it is synthetic), and added one thing: a body the owner always wants to see stays open on the desktop. This page turns that into decisions on the system the repo has. [`desktop-scene.md`](desktop-scene.md) is superseded and kept for history, and still describes the parts this page does not change (the glance views, the state words, the hub's screen); ADR-0038, ADR-0039, ADR-0040 and ADR-0049 (the prompt) record the decisions.

## 1. Why, and what it replaces

- **The finding** (the owner, 2026-11-18, on the tower door with nine portals and Red Light's body open): better than before, but it reads as a painted frame around a little information. Three looks share one screen (a painted gate, flat cards, a game hotbar). A body in the round gate is a list clipped by a circle. Red and gold are spent on ornament, so red cannot mean "overdue" and gold cannot mean "press this". The shelf costs 136 px a portal, and the hub already lists more portals than fit.
- **The direction:** an instrument, not an illustration. Quiet when all is fine, loud when something is overdue. Rectangles on one grid. Words in the UI face, every number in a fixed-width face. One accent, and colour only where it carries a state.
- **What it replaces:** the door, the shelf, the board in the crown, the two large controls, the collection panel and the body inside the doorway, and with them the `door` and `classic` styles and the `windows` mode (ADR-0039). **What it keeps:** the scene window and its read-only `scene` token, the focus window as a portal's own window under its own token, the glance views and their rules, the hub's pages on the hub screen, the state words and the keyboard order.
- **Where it sits:** v1, after O21. The console is the only look; there is no style to choose.

## 2. Terms

| Term          | Meaning                                                                                                                                                               |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Console**   | The scene's composition: the prompt, the strip, the tiles and, while open, the rail and the pane. Anchored bottom left of the gate monitor.                           |
| **Strip**     | The line above the prompt that is always shown: the mark, the status chip, the ticker, the clock, the prompt's control, the hub's control and the open/close control. |
| **Prompt**    | The row at the console's foot, always there (ADR-0049): the command bar's own window, where a line after `/` is a command and any other line goes to Silas.           |
| **Rail**      | One row per portal with a widget: glyph, name, its line view's value, and its state when it is not ready. It is the belt and the collection in one, and it scrolls.   |
| **Pane**      | The rectangle beside the rail. Empty, it shows the summary; a portal's body opens in it as the one focus view.                                                        |
| **Tile**      | A glance slot in the console's look, in a row above the strip. Same slots, same views, same rules as `desktop-scene.md` section 5.                                    |
| **Kept body** | A portal's body the owner keeps open on the desktop, in a window of its own beside the console, back after a restart.                                                 |
| **Family**    | A set of design tokens in `packages/ui`: `glass`, `panel`, and now `console`.                                                                                         |

## 3. The owner's decisions

Fixed on 2026-11-18. An issue that finds one of these impossible parks with the reason rather than deciding differently.

1. **The look is the mockup's:** near-black surfaces, hairline borders, small radii, no painted art, no rivets, no gradients on controls, one soft shadow under a floating surface.
2. **Colour carries state.** Red is only "overdue or failing". Amber is only "waits on the owner". Gold is only the one primary action. Violet is only selection, focus and the mark. A ready portal is not green: ready is quiet.
3. **Numbers, times and ids are in the number face**, tabular, everywhere in the console and in a body shown in it.
4. **A rail, not a belt.** Every portal with a widget has a row; the count never changes the console's size.
5. **A body is a rectangle.** No disc, no ellipse, no clipping by the frame.
6. **A body can be kept open** (the owner, 2026-11-18: "if it's out, it's because I always want to look at it"). The owner keeps a body open and it stays on the desktop, at its own size, across restarts, with others beside it. The pane stays the place for a look at any other portal.

## 4. The `console` family

A third family in `packages/ui/src/tokens.ts` and `styles/tokens.css`, shown in the gallery. Components keep reading the `--wb-*` variables, so every component takes the look on.

| Token                                                     | Value                                                                            |
| --------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `font.ui`                                                 | `'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif`                    |
| `font.number`                                             | `'Cascadia Mono', 'Cascadia Code', Consolas, ui-monospace, monospace`            |
| `window` background, border                               | `rgb(13 13 17 / 0.94)`, `rgb(255 255 255 / 0.09)`                                |
| `window` radius, padding, shadow                          | `10px`, `14px 18px 18px`, `0 8px 32px rgb(0 0 0 / 0.5)`                          |
| `card` background, border, radius, padding                | `rgb(255 255 255 / 0.03)`, `rgb(255 255 255 / 0.09)`, `8px`, `10px 12px 12px`    |
| `text` primary, secondary, muted, faint                   | `#ececf1`, then the same colour at `0.78`, `0.62` and `0.5`                      |
| `control` radius, background, border, hover               | `6px`, white at `0.06`, `0.1` and `0.11`                                         |
| `control` primary, primary text                           | `#ffd27a`, `#17130a`                                                             |
| `control` track, track border, fill                       | white at `0.1`, white at `0.06`, `#ececf1`                                       |
| `chart` grid, empty, fill alpha, series                   | white at `0.06`, white at `0.12`, `0.1`, `#9d7bff` `#ffd27a` `#5b8cff` `#ffb020` |
| `tone` good, warn, bad, info, neutral (flat, no gradient) | `#3ddc84`, `#ffb020`, `#ff453a`, `#9d7bff`, the text colour at `0.62`            |
| `menu` background, border, text, muted                    | `#111115`, `#2e2e36`, `#f4f4f7`, `#a5a5b0`                                       |
| `menu` hover, chosen                                      | `#222228`, `#2c2c34`                                                             |

- **Type scale:** 10.5 px capitals with 0.09em tracking for labels, 12 and 13 px for text, 15 px for a title, 19 px for a headline, 24 to 44 px in the number face for a value.
- **A body's family can be set by the page that shows it.** Every plugin passes `family="glass"` to `WidgetFrame` today. The widget page provides an override that the frame reads first, and sets it to `console` when the body is in the pane or kept open. No plugin changes for this.
- **Contrast:** text on a console surface is at least 4.5 to 1; the faint step is for labels of 10.5 px capitals and up, never for a value.
- **Dropdowns (#981):** every select, in the hub, the console and every body, takes the `menu` tokens from one rule in `packages/ui/src/styles/index.css`: an opaque dark list, bright text (7 to 1 or more on its background), a muted placeholder row (4.5 to 1 or more), a lighter hovered row and a marked chosen one. Every window says `color-scheme: dark`. Where the WebView has the customizable select, the open list has the family's radius, a hairline border, a soft shadow, 32 px rows and a check mark on the chosen one. No file sets a select's colours.

## 5. The surfaces and their geometry

Logical pixels. The shell computes every rectangle (ADR-0030, decision 6) in one pure function, `place_console`, with its tests beside it, and answers them to the page as `rects.console`; the page computes its own only with no shell.

| Surface | Rectangle                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Console | 880 wide, 24 px inside the work area's left and bottom edges. On a work area narrower than 928 it is the work area's width less 48, never under 640.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Prompt  | The console's full width, 44 tall, its lowest part: 24 px above the work area's bottom. The panel sits 8 px above it. Nothing the prompt opens covers the strip, and nothing covers the rail while the console is open (#1004). Closed, a list, a reply or the chat opens over the tiles, 8 px above the strip, the console's width, as tall as the work area allows; open, it opens in the pane beside the rail, from the pane's foot upward, at most the pane's height. The window is one rectangle from the top of what it opened to the row's bottom edge, with a region of those two parts, so the strip between them stays the console's (ADR-0049, ADR-0050). Each part has the strip's corners (`--wb-window-radius`, 10 px) and one frame, its region rounded to match, and the field sits on the row's plate with no box of its own (#993). |
| Strip   | The console's full width, 44 tall, above the prompt. Closed, it is the console's whole panel. Open, it is the panel's top line.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Body    | Under the strip while open: 632 tall, or less when the work area is short (never under 360, with the prompt's row counted). The rail is its left 224; the pane is the rest (656 at full width).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Tiles   | One row of up to three above the panel, 8 px clear of it and of each other, each a third of the console's width and 80 tall; further tiles make rows above, up to four rows and 12 tiles (section 14). They move with the panel.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Pane    | The focus window's rectangle: the body's area right of the rail, inside the panel's border.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Kept    | Section 9.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Hub     | `hub_screen` as today, with the console and its tiles as the zone: beside it when at least 960 by 600 is free, else above it, else over it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

- **The window region** is rectangles only: each tile, and the panel (the strip alone while closed). The prompt's own window, apart from the scene's, has rounded parts (#993). A body window has no region, as on the stage today. The prompt is a window of its own, not a part of the scene window: it opens, hides and closes with the scene's windows, never takes the focus when they open, and stays as it is when another app takes the focus.
- **The stage and the hub screen keep their rules.** A body too wide for the pane opens on the stage; "Open the full page" moves a body to the hub screen and back (#468).
- **Open and closed** is the shell's state, asked for by the page through one scene command, `scene_console(open)`. It starts closed, a restart forgets it, as it forgets the focus, and closing it closes the body in the pane.

## 6. The strip

Left to right: the mark (a violet diamond and the assistant's name in capitals), the status chip, the ticker, then at the right the clock, the prompt's control, "Open the hub" and the open/close control. The prompt is the row under the strip (section 17).

- **The status rule** is computed by the scene page from what it reads today (each portal's state and its line view, and any `due` view a portal offers):
  1. A portal whose tone is `bad`, or whose state is failing: the chip is red and reads `<n> RED`. The ticker names the first one in rail order: its name, its line's state text, and, when it offers a `due` view whose time is in the past, `T+` and the time since, counting every second.
  2. Else a portal whose tone is `warn` or that needs setup: the chip is amber and reads `<n> WAITING`. The ticker names the first: its name and its state text.
  3. Else the chip is quiet and reads `ALL CLEAR`. The ticker shows the nearest `due` item of any portal: `Next:`, its title, its time and `T−` with the time left; or nothing.
- The red chip's dot pulses once every two seconds; under reduced motion it is still. Nothing else in the strip moves but the clock and the `T` time.
- **The ticker is a button** when it names a portal: it opens the console and that portal's body.
- **The clock** is the weekday, day, month and time in the number face, from the page's clock.
- **The prompt's control** (`>_`) asks the shell to give the prompt the keyboard (`scene_bar`; the prompt keeps its own window, token and keys, #504 and ADR-0049; the shell does it only while the scene has the foreground, which the owner's click gives it). Its tooltip says the prompt is below, with its keys when the page can read them.
- **"Open the hub"** is `scene_enter` as today. Offline, the chip reads `OFFLINE` in the neutral tone and the hub's control still works.

## 7. The rail

- One row per portal that is on and has a widget, 30 px tall: its glyph (the set of `desktop-scene.md` section 6, drawn at 16 px as a one-colour stroke), its name, and at the right its line view's `value` in the number face.
- A portal that is not ready shows its state word in place of the value, in its tone ("Set up", "Offline", "Not responding", "No data yet", "Waiting for your OK"). A value is tinted only for `warn` and `bad`.
- **Order:** the portal order first (the saved order that was the belt's), then the rest by name. Where the page can read each portal's cluster it groups the rows under the cluster's name; otherwise it is one list.
- The row of the body in the pane is selected (a lighter surface and a 2 px violet edge). A kept portal's row carries a small mark.
- Click or Enter opens the console when it is closed and opens that portal's body in the pane. A kept portal's row does not open a second copy.
- **A rail key** (#1249): a portal whose manifest declares one `railKey` (GitHub's Board) has that one quiet key at its row's right end, and a press keeps the key's view as the body's (`bodyViewKey`) and then opens the body as the row does, so a body already open or kept open turns to that view.
- Under the rows, at the rail's foot: the summary's way back (a row named "Overview" that empties the pane).
- Keyboard: Up and Down move between rows once the scene has the keyboard; `/` and the command bar's keys are the bar's.

## 8. The pane and a body in it

- **Empty,** the pane shows the summary the scene shows today: how many portals, the count per state, the portals that want something, and the next due item. Drawn by the scene page from what it already reads.
- **A body in the pane** is the focus window with a new place, `pane`: the widget page's wrapper for it has no plate of its own (the frame's window background, border, shadow and radius are cleared there, so the body sits on the console's surface), fills the pane's width, scrolls inside the pane with a thin scrollbar in the console's colours, and uses the `console` family.
- **Its header** is the frame's title and subtitle with three controls: **Keep open** (section 9), "Open the full page" and close. Escape closes it once it has the keyboard.
- One body at a time in the pane, as today.

## 9. Bodies kept open

- **Keeping a body open** is the owner's action in one of two places: the "Keep open" control in a body's header, or the portal's page in the hub ("On the desktop": "Keep open on the desktop"). The same control lets it go.
- **What is saved:** an ordered list of portal ids in core, a new scene part `kept` (at most six, no duplicates). It changes one portal at a time through one route, `PUT /v1/layout/<portal>/kept`, which adds or removes that id, refuses a seventh and an unknown portal, and announces `core.sceneChanged`. The hub and the shell both use it, so neither can overwrite the other's change. Reading the list leaves out a portal that is off or has no widget and keeps it saved for when it is back. Nothing Silas suggests keeps a body open without the owner's OK.
- **The body's control** asks the shell (`widget_keep`, for its own window only). The shell refuses it unless the scene is on and the caller is the body in the pane or a kept body; then it saves through the route above.
- **What the owner sees:** each kept body in a window of its own, place `kept`: a plate in the `console` family at the body's own size, never larger than the pane (656 by 632, scrolling inside past that) unless its manifest asks for more (section 16), with its title and the control (pressed) in its header. It is the portal's own page under its own token, so its buttons work as in the widget. Its lock frees it to be dragged, and the place the owner leaves it in is saved (section 16); its size is never saved.
- **Where they sit** is computed by the shell: a first row to the right of the console, bottom-aligned with it, left to right in the saved order, 16 px apart; then rows above the console and its tiles across the work area, each bottom-aligned 16 px above the row below. A body the owner has placed sits where it was left instead (section 16). A body that fits nowhere is not shown, and the hub's page says so. They re-flow on a display change and move with the console to another gate monitor. The hub screen may cover them while it is open.
- **One window per portal.** A kept portal is never also opened in the pane or under a slot: its row is marked and its click does nothing more. Keeping open the body that is in the pane closes it there first.
- **With the scene's windows:** kept bodies belong to the scene window, hide and show with it, close when core goes and come back when it returns, like every other window of the scene. A kept window that crashes comes back as a kept body.
- **The list** stays saved when the scene is off; no kept window is open then.
- **Cost:** one renderer per kept body, about a widget window's (ADR-0010). ADR-0030's memory bar is for the scene with nothing kept open; each kept body adds to it by the owner's choice, and the cap bounds it (six, section 14).
- **The word** is "kept open", never "pinned": a widget's pin is its lock (`LockPin`).
- **Six, and Full (ADR-0040).** Up to six bodies are kept, not four. A kept portal's tile is not drawn, and the bodies are placed in the portal order. "Full" in the Desktop page is "keep open": the same list, the same route and the same window.

## 10. States

| State              | What the owner sees                                                                                                                                         |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| All clear, closed  | The tiles and the strip: `ALL CLEAR`, the next due item if any, the clock. The rest of the desktop is the owner's.                                          |
| Something overdue  | The chip red with its count, the ticker with the portal, its words and the time since. The tiles and kept bodies do not move.                               |
| Waits on the owner | The chip amber with its count; the row of each such portal carries its state word in amber.                                                                 |
| Open, no body      | The rail and the summary in the pane.                                                                                                                       |
| A body in the pane | The portal's body in the rectangle, its row selected.                                                                                                       |
| Kept               | The body beside the console, back after a shell or core restart.                                                                                            |
| Core offline       | `OFFLINE` on the chip, every row "Offline", tiles as `desktop-scene.md` section 8 says, the hub's fallback reachable, kept bodies close until core is back. |
| Empty home         | The strip with `ALL CLEAR`, an empty rail that says how to switch a portal on, the hub reachable.                                                           |
| Reduced motion     | No pulse and no slide; every state readable.                                                                                                                |

## 11. Plain where it matters

`docs/brand.md` holds: errors, confirmations, health, money and anything urgent carry no decoration and no story in their words. The console has no story art at all; the story lives in the mark, the assistant's voice and, later, a theme. A portal's own glyph and the art slots of the other styles are untouched.

## 12. Done when

| Scenario                              | Expected result                                                                                                                             |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| The desktop starts                    | The strip and the tiles bottom left; no door, shelf or orb; there is no style to choose.                                                    |
| Open, pick a portal                   | Its body in the pane as a rectangle, numbers in the number face, no clipping; picking another replaces it.                                  |
| 9, 12 and 20 portals                  | The console's rectangle is the same; the rail scrolls; nothing is cut.                                                                      |
| Something overdue                     | The chip and ticker say what and for how long within a few seconds of the portal's own state; clearing it returns the strip to `ALL CLEAR`. |
| Keep Weight open, restart the shell   | Weight's body is open beside the console at its own size, and its log box works.                                                            |
| Keep three open, let one go           | The rest re-flow; none overlaps the console, a tile or another body; all are inside the work area.                                          |
| Landscape and portrait, 100% and 150% | Everything on screen and sharp; the hub screen opens by its rule.                                                                           |
| Core offline, needs setup, failing    | Plain state words, no stale value shown as current.                                                                                         |
| Keyboard                              | The strip's controls, the rail and a body are reachable without a mouse.                                                                    |

## 13. Where each decision lands

| Issue                     | What it takes from this page                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| #693                      | section 4: the `console` family and the override                                                                   |
| #694                      | sections 1 and 3: the console as the only look in core and the hub                                                 |
| #695                      | sections 5 and 6 (the two commands): the shell places the console                                                  |
| #697                      | sections 6, 7, 8 (the empty pane) and 10: the scene page                                                           |
| #699                      | sections 4 (the override) and 8: a body in the pane                                                                |
| #700                      | section 9 and ADR-0038, decision 6: bodies kept open                                                               |
| #701                      | sections 3 and 6: Red Light's body and its `due` view                                                              |
| #702                      | section 4: the hub's pages in the console's look                                                                   |
| #703                      | section 12: the console checked end to end, and a build staged                                                     |
| #704                      | section 3: `console` becomes the default; moot since ADR-0039 made it the only look                                |
| The decommission's issues | sections 1 and 3, ADR-0039: the old looks and `windows` mode out of core, hub, shell, scene page and widget page   |
| The desktop list's issues | sections 9 and 14, ADR-0040: `slots` as a list, the `desktop` route, the shell's tiles and bodies, the hub's table |

## 14. One list for what sits on the desktop

The owner's finding of 2026-11-19, in short: the portals should have fuller views on the desktop, readable without clicking into anything; picking six is fine for now, but it should be possible to add more; there should be no placeholders for the ones not picked; and the menu is ugly, so the system is to be rethought. [ADR-0040](../adr/0040-one-list-for-what-sits-on-the-desktop.md) records the decisions.

**The idea:** the Desktop page is one table of every portal, in the portal order, and each row has one control with three positions: **Off, Glance, Full**. Slots, the slot count, empty rows, native selects, the Save button and the green "Saved" go.

1. **Two sizes, one control.** Glance is the 288 by 80 tile (a slot's view). Full is the portal's body kept open (section 9). The control is a flat segmented control in the console's look: a grey selected segment, never gold, never green.
2. **A portal is on the desktop once.** Full wins: while a portal's body is kept, its tile is not drawn. "Let go" returns the portal to what it was before: Glance if it has a glance entry, else Off.
3. **One order for everything.** The portal order orders the rail, the tiles and the kept bodies. Each row has up and down buttons (two small square hairline buttons). Tiles fill rows of three in that order; bodies are placed in that order.
4. **Caps follow the screen.** Glance: up to 12 (four rows of three). Full: up to 6. The shell draws, in order, what fits and leaves the rest out; the switcher tile stays for the tiles left out. The caps stay because each full body is its own renderer (ADR-0010's cost) and more than four rows of tiles would cover the desktop.
5. **No medium size.** A third size would need a new view for every portal; the full body in the console family is already the dense view. Revisit only if the owner asks after using Full.
6. **Choosing the glance view.** When a portal offers more than one glance view, a second small segmented control with the views' names shows in the row, only while Glance is chosen. With one view nothing shows. The default is the portal's first declared glance view.
7. **Saving.** Every change saves at once, one request per change. No Save button, no "Saved". On a failure the control returns to its old position and the row shows one red line.
8. **Rows that cannot be shown.** A portal that is off or needs setup: the row is dimmed and only Off is active, with "Switch it on first" or "Needs setup" in amber, a link to the portal's page. A portal with no glance view: the Glance segment is disabled.
9. **No room.** If the hub can read the shell's last placement, a row left out says "No room on this screen" in amber. If it cannot, one static line stays under the table: "Items that do not fit the screen are left out, last first."
10. **The page.** Title "On the desktop". One table, hairline rows, and a foot line with counts ("3 at a glance · 2 full"). Nothing else is on the page after ADR-0039.
11. **On the desktop itself** nothing new: a body's header keeps "Keep open" and "Let go". A quick control on a tile is a later idea.
12. **From the prompt** (#977, section 17): the owner can ask Silas to add, swap or remove a tile ("show my to-do list down here"). Silas reads the tiles and the views on offer (`assistant.desktop`) and asks for the whole new list (`assistant.setTiles`), which waits in the plan like any change; Save applies it through the same write as this page's, and the tiles redraw with no reload. The plan shows the tiles after the change with "new", "view changed" or "removed"; nothing is "moved", because the tiles follow the portal order (point 3). A portal whose body is kept open has no tile, so adding one is refused with that reason. Silas changes the tiles only when the owner asks in that message, never as a suggestion and never in a turn it started; kept bodies, the rail's order, hotkeys and themes are not reachable from the prompt.

**What is saved (core).** `slots` is a plain ordered list of `{ portal, view }`: no empty entries, no count, at most 12, a portal at most once; an old `{ count, views }` reads as its non-empty views in order, later duplicates of a portal dropped. `kept` stays as it is, at most 6. Off is in neither list; Glance is in `slots` and not kept; Full is kept, and its `slots` entry is left untouched.

**The route.** `PUT /v1/layout/<portal>/desktop` with `{ show: "off" | "glance" | "full", view? }`, for the admin only like the kept route. It changes that one portal in both lists inside one store transaction, so the hub never writes whole lists. Off removes it from both; Glance adds or updates its entry and removes it from `kept`; Full adds it to `kept` (past the cap the answer is 409) and leaves `slots` alone. The kept route stays for "Keep open" and "Let go".

**The page.**

| Row state                 | What the owner sees                                                       |
| ------------------------- | ------------------------------------------------------------------------- |
| Off, Glance or Full       | The portal's name, the three-position control, up and down                |
| Glance, several views     | The second control with the views' names                                  |
| Off or needs setup        | Dimmed, only Off active, "Switch it on first" or "Needs setup" in amber   |
| No glance view            | The Glance segment disabled                                               |
| Left out for lack of room | "No room on this screen" in amber, or the one static line under the table |
| A save that failed        | The control back at its old position and one red line in the row          |

**The shell.** Tiles are the `slots` entries whose portal is on and not kept, in the portal order, in up to four rows; the rule that drops rows on a short screen stays. Kept bodies are placed in the portal order, six at most.

## 15. As built

Checked end to end for #703 on 2026-11-20: the acceptance table (section 12) on a dev home with nine portals, then ten, twelve and twenty with synthetic stand-ins, on landscape and portrait work areas at 100% and 150%, with page captures; the shell's self-test, which passes in the console on a home saved with the `windows` mode, the door style and Weight kept open (core answers the scene and the console, and no widget window opens); and the owner's own pass on the real desktop on 2026-11-19 (#703's comments). What differs from the plan above:

- **The rail's order** is core's portal order whole: the saved order, then the rest by cluster and name. The scene token cannot read the clusters (`GET /v1/layout` is the admin's), so the rail is one list with no cluster headings (section 7).
- **A portal's line view** is its first view of the line shape: the free `line`, or the portal's own when it declares one, which core lists in its place (#703).
- **A long rail value** is shortened between words to 26 characters with the whole on hover, and a value too long to sit beside the name takes the row's second line (#749). A name and a figure are never cut; a sentence may end in "…".
- **The strip on a narrow console** drops the clock's date before the ticker is cut, and the ticker's whole line is its tooltip (#878). The clock shows seconds. Offline, the ticker reads "Core is not answering. Trying again." (#835).
- **The command bar's control** shows `>_`. Its tooltip says what the bar is for and its keys, and where to change them when another app holds them: `GET /v1/layout/scene` answers the bar's keys and the shell's report (2026-11-20). A click opens the bar, and a blur closes it only once Windows says another window has the foreground: WebView2 reports a blur while the bar's page loads, which used to close it at once.
- **A body on the stage:** while a body that outgrew the pane is on the stage, the pane says where it went, with "Bring it back" (the body opens again in the pane, its folds shut) and "Close it", instead of standing empty (2026-11-20). A body's one-line text cut with an ellipsis doesn't count in its narrowest width, so a long line never sends it out.
- **The mark** reads `SILAS`, not the assistant's name from the owner's settings: the scene token reads no profile.
- **The rail's keys:** Up and Down, and Home and End for its first and last row, the Overview row included (#835).
- **The Overview** counts each state once and lists at most six portals that want something, then "and <n> more" (#823).
- **Kept bodies:** six at most, not four, in the portal order, and "Full" on the Desktop page is the same list (ADR-0040, section 14).
- **The console's least width:** on a work area narrower than 688 the console is the work area less 48, so under 640; the shell and the page place it by the same rule.
- **The self-test** counts only focus views in its focus stages, so a home with a body kept open passes it (#703).
- **With no shell** (dev in a browser, the e2e), a row opens the portal's body in a browser window of its own, not in the pane: the pane is the shell's window.
- **Something overdue** cannot be caused on a dev home (Red Light's `due` view answers only while the lights portal holds a light red), so that row is proven by the tests and by a capture with core's answers for Red Light replaced in the browser; the owner's look at a real red light is the last check.
- **Landscape at 150% and portrait at 100%** on a real monitor are the owner's: they need a Windows display-scale change.

## 16. A kept body that moves, and a larger one

The owner, 2026-11-20: a larger pane on the desktop that watches GitHub, switched on in the hub, with a lock to move it where it suits the work. [ADR-0046](../adr/0046-a-kept-body-can-be-moved.md) records the decisions; the GitHub portal (#947, #948) is the first to use them.

- **The lock.** A kept body's header has a lock beside "Let go", a padlock of its own, closed at the start. Pressed, it opens ("Lock in place"), the header becomes the drag handle and "Put back" shows. Only a kept body has it. The word is "lock", never "pin".
- **Its place** is saved half a second after the owner stops moving it, and again when locked: the top-left in logical pixels from the gate monitor's work area, in core's scene part `keptPlaces`, through `PUT /v1/layout/<portal>/kept/place` (`{ place: { x, y } | null }`). The shell puts a placed body there, inside the work area, and flows the others by section 9's rule. "Put back" and "Let go" forget the place. After a restart every body is locked again.
- **A larger body.** A manifest's `kept: { width, height }` (656 to 1280 by 632 to 1000) is that portal's largest kept size; core answers it in `kept.sizes` and the shell caps the body at it and at the work area.
- **Links** in a body open in the default browser when they are `https://`; any other scheme is refused.

| State              | What the owner sees                                                              |
| ------------------ | -------------------------------------------------------------------------------- |
| Locked (the start) | The closed padlock; the header is not a handle                                   |
| Unlocked           | The open padlock, a grab cursor on the header and "Put back"                     |
| Moved and locked   | The body where it was left, there again after a restart                          |
| Put back           | The body back in section 9's flow                                                |
| The screen changed | A placed body moved just enough to be wholly inside the gate monitor's work area |

## 17. The prompt

The owner, 2026-11-21: the command bar is buggy as a floating window; it should be a prompt that is always at the bottom of the desktop, where a day typed in one go becomes a list that is saved only after it was seen and approved. [ADR-0049](../adr/0049-the-prompt-is-a-row-of-the-console.md) records the decisions. On 2026-11-22 the owner asked for the next round: the one message and one reply become a chat that stays open, where a day is talked through before anything is saved ([ADR-0050](../adr/0050-a-conversation-keeps-one-plan-open.md)).

- **The row** is the bar's own window at the console's foot (section 5), in the `console` family, with the strip's corners and one frame, the field on its plate with no box of its own (#993): a text area of one line that grows to six and then scrolls, with the placeholder "Tell Silas about your day, or type / for commands".
- **The keyboard.** The owner's click in it, its hotkey or the strip's control gives it the focus; the hotkey again gives the focus back to the window that had it. No page and nothing Silas does can focus it. Losing the focus changes nothing in it.
- **A slash line** lists the commands that match, and Enter runs the picked one. It never spends AI.
- **Any other line** goes to Silas on Enter, under the caps; Shift+Enter is a new line. While Silas works the row says so, naming the portals whose tools the turn is running ("Silas is working: Meals…", #1070), and the field is read-only. The line stays after a failure and clears after a run that worked.
- **A result** (the command list, a command's reply, the chat) never covers the strip, and never the rail while the console is open (#1004): the strip is the one line that is always shown, and the owner works from its open control and the rail's rows. With the console closed it opens over the tiles, above the strip, which shows between the result and the row. With the console open it opens in the pane, beside the rail. Opening or closing the console moves an open result to its other place. Escape closes it and gives the focus back to the window that had it, however the prompt got the keyboard (#990); the chat's thread and plan are kept. A command's reply, note or error has a close control at its top right, as the chat's head has (#991). The prompt is on top of other apps only while it has the keyboard: a result left open drops under every app and stays over the console, and a draft of several lines folds to one line with an ellipsis until the prompt has the keyboard again.
- **With no console** (#1043): after a fall back, or with the scene off, the prompt's keys open the prompt on its own, the row's size, centred near the foot of the monitor under the cursor. A result and the chat grow it upward, to the work area's top at most. Escape with nothing open, the keys again or a click elsewhere close it.
- **The chat** (ADR-0050). A free line opens a thread above the row, oldest at the top: the owner's lines and Silas's answers, scrolled to the newest. It is read from core when the window opens, so it is there after a restart, and the page keeps nothing in the browser's storage. It stays open while the owner types the next line and when another app takes the focus; a close control and Escape close it, and the thread and the plan come back on the next free line or from the chat control on the row. "New chat" forgets the thread, after one confirm when a plan is open. A slash command's reply shows as before and never joins the thread.
- **A plan** is one panel pinned at the thread's foot, above the field: every entry Silas would make, grouped under each portal's name, each a ticked box, the action's label and its exact input, with their numbers as core gives them. Nothing is saved yet. It is the one open plan of the chat: a later line adds to it or takes from it ("leave the second one out"), and the panel shows the list as core answers it after each turn, with its cost and the time it has left. What Silas recommends is in its answer, never on the list, until the owner says yes. "Save <n>" is the one gold button and writes what is left ticked, with no AI; Ctrl+Enter is the same press while the field is empty. Cancel ends the plan; Escape only closes the chat, and the plan waits. After Save its results show in the thread and the panel goes. A plan runs once, within 30 minutes of the chat's last turn.
- **The console's tiles** can be changed from the prompt ("show my to-do list down here"): the plan shows the tiles after the change in the order the console draws them, the removed ones last (#993), with "new", "view changed" or "removed" (section 14, point 12), and Save applies it. Kept bodies, the rail's order, hotkeys and themes are not reachable from the prompt.

| State          | What the owner sees                                                                           |
| -------------- | --------------------------------------------------------------------------------------------- |
| Empty          | The placeholder; the row never moves                                                          |
| A slash line   | The matching commands above the row, the picked one marked                                    |
| Silas working  | The line in the thread, "Silas is working…" (with the portals it reads) and a read-only field |
| An answer      | Silas's words under the owner's line in the thread, and the cost                              |
| A plan         | The checklist pinned under the thread, numbered: "Save <n>", "Cancel", the cost               |
| Saved          | In the thread: each entry "Done" or its failure in red; one left out "Left out"               |
| A plan is gone | "That plan was already used or has run out." and "Close"                                      |
| Chat closed    | The row alone; "Chat", or "Chat · <n> to save", brings the thread back                        |
| New chat       | With a list waiting: one question first, "Yes, new chat" or "Keep it"                         |
| Core offline   | "Offline" in the row, and nothing is sent                                                     |
