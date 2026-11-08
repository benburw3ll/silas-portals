# The desktop scene

What the desktop looks like once it is one scene instead of nine windows (O12): a gate, a belt of orbs, a few glance slots, one focus view, and the hub's pages reached through the gate. The owner drew the direction on 2026-11-08 in four concept images, kept with the owner's files (they carry sample data and generated copy, so they stay out of the repo). This page turns the owner's decisions into decisions on the system the repo has, keeps the session's proposals as proposals to validate, and lists what is still open. Where it departs from a concept, it says so and why. The story's name for the place behind the gate is the Overlord Watchtower ([lore](../lore/chronicle.md), 2026-11-08); this page uses the system's terms.

## 1. Why, and what it replaces

- **Today** (N5 and N6, built 2026-11-08, waiting for the owner's use): one transparent window per widget (ADR-0010), a dock that tidies them into a column (#294), a one-line compact view that grows on hover (#295), and each body brought in step with the approved look (#356 to #364, `v1-screens.md` section 2). The nine bodies and the hub's pages are kept whole by this page.
- **The finding:** a column of rectangles is still a column of rectangles. An expanded body is a large card; two can overlap; every new portal adds one more window; nothing reads as one place. The dock was the smallest fix for the testing week, not the end state.
- **What this page supersedes,** once O12 lands and the owner switches the layout mode to `scene`: `v1-screens.md` section 2's column as the desktop's composition, and the per-widget window as the thing the owner arranges. **What it keeps:** the glass family, the tones, the compact line (it becomes every portal's free glance view), the nine bodies (they are the focus view), sections 3 and 4 of `v1-screens.md` unchanged in function, and the window mode itself as the fallback and the way back.
- **Where it sits:** O12 is part of v1, after O4 (the owner's call, 2026-11-08). The testing week starts on N6's desktop; the first two issues (the entry-model pick, the ADR) run beside the week and decide before any shell code is written; the v1 release waits for the owner to have used the scene (`../testing/release-gate.md`, gate 2).

## 2. Terms

These are the system's words for the scene. They go in issues, code and the hub; the story decorates them in the lore line only.

| Term            | Meaning                                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Scene**       | The desktop composition the shell shows when the layout mode is `scene`: the gate, the belt, the glance slots and, while one is open, the focus view. The other mode is `windows`, today's. |
| **Gate**        | The anchored desktop object: the entrance to the hub's pages, and the socket the belt hangs on. Bottom left of the gate monitor by default, at a modest, fixed idle size.                   |
| **Orb**         | A portal's token in the scene: a glyph that reads as the portal (a lamp, a door lens, a table, a graph), its name, and a ring that carries its state.                                       |
| **Belt**        | The ordered, bounded set of orbs shown around the gate. The limit is a setting.                                                                                                             |
| **Collection**  | Every portal with a widget, reached through the gate: searchable, ordered, where a new portal arrives. The belt is the part of the collection the owner equipped.                           |
| **Glance slot** | One of a few fixed places (count is a setting; the concepts show three) that shows one glance view without hover. The owner picks what goes in each; empty is allowed.                      |
| **Glance view** | A bounded, typed projection a portal offers for a slot: its compact line (every portal has this one), a still with a caption, a graph with a value, a due item. Portal scoped, versioned.   |
| **Focus view**  | One portal's full body in a reserved place, opened from its orb; one at a time; never over a slot or the gate's controls.                                                                   |
| **Entry**       | Activating the gate to reach the hub's pages (Widgets, Usage, Automations, Assistant, Settings, Design). How the pages stay legible at a modest gate size is the first issue's question.    |

## 3. The owner's decisions

Fixed on 2026-11-08. An issue that finds one of these impossible parks with the reason rather than deciding differently.

1. **One gate, bottom left.** A large, elaborate gate is the desktop's anchor, and its preferred form emerges from the bottom-left edge of the screen.
2. **The gate keeps its footprint.** Idle, it is the modest size of today's widget stack, never larger. On entry it may grow a little, and keeps its form and its bottom-left anchor. A separate full-size dashboard rectangle was rejected; so was a gate that doubles in size.
3. **Orbs, not windows.** Portals show as recognisable orbs. As portals multiply they never become more overlapping windows; the whole set is organised through the gate.
4. **Some things show without hover.** A fixed set of glance slots shows information at a glance. The owner picks which portal views fill them. A new portal never takes a slot by itself.
5. **One in focus.** One portal's detail comes forward at a time, and it never covers a persistent view.
6. **The hub through the gate.** Every function the hub's pages have today stays reachable through the gate. The hub is the only place the owner changes some settings, so nothing is lost to gain the look.
7. **The mood:** blackened iron, aged brass, gothic tower architecture, violet energy, controlled ember-red branching circuits, switches, relays and truth-table machinery, and a small, busy Silas at AND/OR/IF-THEN mechanisms. Wicked, clever and playful; not horror.
8. **A redesign, planned first.** Nothing replaces the v1 implementation silently, and nothing is built before the decision issues below are done.

## 4. The surfaces (proposals to validate)

| Surface      | Job                                   | Bounds                                                                                                                   | States                                                                                    |
| ------------ | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| Gate         | The anchor and the entrance           | Bottom left of the gate monitor; idle size fixed; entry growth capped by a setting (proposed at most 1.25 times idle)    | idle, entered, core offline (the gate shows "Offline" and still opens the hub's fallback) |
| Belt         | Recognise and open portals            | At most N orbs (setting; proposed 6 to 8); the rest in the collection; hit targets never wander                          | each orb: live, needs setup, failing, offline, waiting for approval, off                  |
| Glance slots | Show chosen information without hover | A fixed count (setting; proposed 3), fixed geometry per slot, along the top of the gate monitor; one view each, or empty | live, stale, needs setup, failing, offline, empty, urgent                                 |
| Focus view   | One portal's body, on demand          | One reserved place sized to the largest body; one at a time; never over a slot or the gate's controls                    | open, closing, none                                                                       |

The **gate monitor** is a setting (default the primary monitor); the dock's monitor setting is its ancestor. **Geometry:** the shell owns it (ADR-0010's split stays: core keeps the choices, the shell measures and moves); every rectangle of the scene is inside its monitor's work area at 100%, 125% and 150% scaling, with the taskbar on any side. On a display change the scene is placed again after the same settle delay the widgets use today.

## 5. Glance views

A glance view is what a portal can show in a slot. The rules:

- **Every portal has the line view for free:** the compact line it already gives `WidgetFrame` (`CompactLine`: a tone dot, the name, one value, a state text). No portal needs a change to appear in a slot.
- **A portal may declare more shapes,** each bounded and typed: a **still** (an image with a caption and a state word; the doorbell's latest still), a **graph** (a sparkline with one value and one change; a weight trend), a **due item** (a title, a time, a state; the next meal). The shapes are a shared layout contract, so a slot never changes size for its content.
- **Content is a projection core serves,** not a widget rendering under a wider token: a slot reads only its own portal's view, under that portal's scope, and writes nothing. Live video never plays in a slot; a still can, and the live view stays in the focus view, where the portal's own code runs under its own token as today.
- **States identify the portal and say what happened,** in the words the compact line uses today (`COMPACT_STATE_TEXT`): "Set up in the hub", "Not responding", "Offline", "No data yet". A doorbell event uses plain, urgent words and never a story line.
- **Choosing is the owner's action:** in the hub's Widgets page, pick a slot, a portal, then one of its views, with a preview, then apply; reorder, replace or clear. Whether one portal may fill two slots is open (section 13). A suggestion from Silas to change a slot is a proposal and waits for the owner's OK (#148).

## 6. Orbs and growth

- **Identity from the glyph and the name,** not colour alone: a lamp, a door lens, a table, a graph, a dial, a jar, a gauge, and a generic form for a portal that declares none. The name is always shown or one hover away; a state ring plus a word carries the state (the tones of `v1-screens.md`, section 1).
- **The belt is a hotbar, the collection an inventory.** The belt holds at most N orbs in a saved order. Adding a 10th or a 20th portal adds it to the collection, with a short arrival cue, and changes neither the belt nor the slots until the owner equips it. The collection is searchable by name, reachable by keyboard, and scales to any count.
- **Hover brings one orb forward; click or Enter opens its focus view.** Slow idle motion is allowed inside the budget (section 11); hit targets never move under the pointer.
- **No rewards, no shame.** Health, money and habit portals get the same ring and word as any other; an urgent doorbell event takes priority on its orb and in its slot with plain words.

## 7. Entry: the hub's pages through the gate (open; the first issue decides)

The hub's Settings, Automations and Assistant pages need more room than a modest gate holds. Three models are prototyped in the browser before any shell work; the owner picks one, and the pick is recorded here.

1. **The viewpoint moves in.** Activating the gate plays an approach (the gate swells to its cap, the view moves inward), then the hub's pages open at a usable size, styled as the interior, with their own navigation; the desktop gate stays modest underneath. Leaving reverses the approach. Cheapest to build: the hub window exists.
2. **An aperture unfolds.** The gate swells to its cap and a panel unfolds from it, anchored to the gate and bounded (proposed at most 60% of the work area), with the pages inside, scrolling. Keeps everything attached to the gate; harder on small monitors.
3. **Zoom and pan inside the ring.** The pages render inside the gate with zoom and pan. Included so the owner can see it rejected or kept; forms at that size are the risk.

Whatever the pick: the entered hub's heading reads "Overlord Watchtower", the owner's name for the place (the concepts show it over the navigation), while "hub" stays the word in settings copy, errors, commands and docs; the gate's growth is capped by a setting; Escape, a close control and clicking the desktop leave; leaving restores the same composition and slots; the tray's "Open hub" keeps opening the plain hub window, which is the recovery route when the scene is down.

## 8. States

| State                    | What the owner sees                                                                                                                                   |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Idle                     | The gate, the belt, the slots. No large card. The rest of the desktop is the owner's.                                                                 |
| Orb focus                | One body in the focus view; slots and gate unchanged; the body's buttons work as in the widget today.                                                 |
| Entered                  | The hub's pages per the picked model; the gate at most its cap; the slots stay.                                                                       |
| Core offline             | Every slot and orb says "Offline" with the last data marked stale; the gate still opens the hub's fallback page; buttons are off. No false live data. |
| Portal needs setup       | Its orb and any slot it fills say "Set up in the hub"; the step itself is in the hub (it may name a command).                                         |
| Portal failing           | "Not responding" on its orb and slot; the focus view shows the portal's own note.                                                                     |
| Portal off               | Its orb leaves the belt and the collection shows it as off; its slots show empty with the portal's name.                                              |
| Empty home               | The gate, an empty belt, empty slots that say how to add a portal, and the hub reachable. Boots healthy.                                              |
| Shell or core restart    | The scene comes back as it was: belt order, slot choices, focus closed.                                                                               |
| Scene unavailable        | The shell falls back to `windows` mode for this run and says so in the tray; the hub shows the reason and the switch.                                 |
| Locked or shared desktop | Open (section 13): whether a still from a camera shows while the session is locked, and whether slots can be blanked on demand.                       |

## 9. Windows, tokens and security (the ADR decides)

ADR-0010 chose one window per widget, measured memory (about 34 MB of private working set per window, 600 MB for nine on the private metrics), and rejected several widgets in one window because per-widget z-order, click-through on transparent areas and dragging between monitors get hard. A widget window runs under a `plugin:<id>` token and may call four shell commands for its own window; the hub runs under `admin` and may call none (ADR-0027 keeps both). The scene changes what a window is, so a new ADR supersedes or narrows ADR-0010 after a spike measures the candidates:

- **A. A scene window plus portal windows.** One transparent window per monitor that has the scene, under a token that can read the plugin list, each portal's state and its glance views and nothing else; the focus view and any slot that runs a portal's own code are separate windows under `plugin:<id>` tokens as today. Few windows, per-portal isolation kept, two window kinds to keep at the bottom and in step.
- **B. Everything in one window under one token.** Rejected before measuring: a portal's code would run under a scope that sees every portal (ADR-0026, "Built for one" rule 11), and one renderer fault would blank the whole desktop.
- **C. Today's windows, arranged into a scene.** A backdrop window for the gate and belt art, and one window per widget placed by the shell as slots and focus. Nothing new in tokens; twenty portals would be twenty windows, which ADR-0010's numbers rule out, so at most a transition.
- **D. Several webviews in one window.** Tauri's unstable multi-webview feature (#295 passed on it); re-checked at the spike's Tauri version, with its process and token story.

What must hold whatever is chosen: per-portal tokens for anything that runs a portal's code; no portal reads another's data except through core's declared contracts; writes only from an owner action; the fallback page while core is down; `WS_EX_TOOLWINDOW` and the bottom of the z-order for every desktop window; no focus taken from the owner's app; the self-test covers each window kind; and the memory bar on the private metrics with nine portals, then twenty.

## 10. Monitors, scaling and input

- **One gate monitor** (setting), the slots on it; whether slots may sit on a second monitor is open. Unplugging the gate monitor moves the scene to the primary, whole; replugging puts it back, as widget places do today (`layout.rs`, `resolve`).
- **Scaling:** 100%, 125% and 150% on the same desktop, text sharp, no rectangle clipped.
- **Input:** hover brings an orb forward without taking the focus; click, Enter and Escape work from the keyboard once the scene has the focus (a keyboard path into the scene exists, and the hub remains the full keyboard route); transparent areas of a window pass clicks through to the desktop only where the ADR says it is safe; Win+Shift+W hides and shows the whole scene; Alt+Tab, Task View and the taskbar show none of it.
- **Arranging:** the owner moves the gate between monitors and corners from the hub, not by free drag; the tray's "Arrange widgets" and "Tidy widgets" apply to `windows` mode only.

## 11. Look and motion

- **The glass family is the basis** (`packages/ui`, `v1-screens.md` section 1): gold for the one primary action, the tones with their words, the number font for numbers. The gate, the orbs and the machinery are code-native art (SVG, CSS, at most one canvas layer per window) on those tokens; generated concept art is a reference, never an asset.
- **The art depends on O8 only for theming.** The scene ships its own art as the default look and declares art slots (#94) so O8's themes can re-skin it later; it does not wait for the theme system (#89 to #91). The performance numbers of #163 apply now: animated layers at 30 fps at most, paused while hidden, covered, on battery, locked or under reduced motion; at most one canvas layer per window; a still fallback for every animated layer.
- **Plain where it matters:** camera stills, graphs, text fields, confirmations, approvals, errors, health, money and anything urgent carry no decoration over them and no story in their words (`docs/brand.md`, "Where to keep it plain"). Silas's machinery is idle art and a view of what is running; it never presents Silas as a second agent or as menacing.

## 12. Done when (the acceptance matrix)

The milestone's "done when", scenario by scenario. The last issue of O12 checks every row on a dev home with nine portals plus a synthetic 10th and 20th; the owner checks them on the real machine after the install.

| Scenario                                  | Expected result                                                                                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Idle desktop                              | The gate bottom left, the belt, the chosen slots; no overlap; the rest of the desktop usable.                                                     |
| Hover an orb                              | One orb comes forward; nothing else moves.                                                                                                        |
| Open and switch focus                     | One body in the focus view; opening another closes the first; neither covers a slot or the gate's controls.                                       |
| Add a 10th and a 20th portal              | Both are in the collection and findable by search; no new window or card; the belt and the slots unchanged.                                       |
| Choose a slot's view                      | A preview, then the chosen view; the choice survives a core and a shell restart.                                                                  |
| Enter the gate                            | The gate grows at most to its cap; every hub page is reachable and its forms usable; leaving restores the composition.                            |
| Core offline, portal needs setup, failing | Plain state words, no false live data, a way into the hub's settings.                                                                             |
| A doorbell event, a proposal              | The event is plain and prompt on its orb and slot; the proposal still waits in the inbox for the owner's OK.                                      |
| Two monitors, 100% and 150%               | Everything on screen, sharp, with no lost click target; unplug and replug keep the scene.                                                         |
| Reduced motion, all day idle              | No required animation; every state readable; CPU, GPU and memory inside the budget; memory on the private metrics with nine, then twenty portals. |
| Scene unavailable                         | The shell falls back to `windows` mode and says so; the hub opens from the tray.                                                                  |
| Keyboard                                  | An orb, the focus view, the slots' choices and entry are reachable without a mouse.                                                               |

## 13. Fixed, free and open

**Fixed** by this page: the terms, the owner's eight decisions, the four surfaces and their jobs, the glance view rules (free line view, typed shapes, projections under the portal's scope, no auto-claim, plain states), the belt and collection behaviour, the state table, what must hold in the ADR, the plain-where-it-matters rule, and the acceptance matrix.

**Free** for the builder: exact sizes and spacing within the caps, glyph design, the arrival cue, the approach animation within the budget, the collection's layout, and anything the concepts show that this page does not name (their numbers, dates, copy and camera scenes are synthetic).

**Open,** decided by the issues named in section 14 and recorded here when decided:

1. The entry model (section 7), and with it the growth cap's default.
2. The slot count's default, whether a slot may be empty by default, and whether one portal may fill two slots.
3. The belt limit's default, the order rule, and the arrival cue.
4. Hover-preview or click-open for the focus view, and where the focus view sits on an ultrawide or a portrait monitor.
5. Slots on a second monitor, and what happens when the gate monitor goes.
6. A camera still in a slot: opt-in, and what shows while the session is locked or the desktop is shared.
7. The window model (section 9).
8. What is code-native art and what, if anything, is an authored asset, with the always-on budget.

## 14. Where each decision lands

| Issue | What it takes from this page                                                                                        |
| ----- | ------------------------------------------------------------------------------------------------------------------- |
| #385  | section 7 and open points 1 to 5: the prototypes, the owner's pick, and this page's record of it                    |
| #386  | section 9 and open point 7: the spike, the ADR, the migration and the fallback                                      |
| #387  | section 4's settings, the `windows` and `scene` modes, and the carry-over of the dock, cluster and compact settings |
| #388  | section 5: the shapes, the projection routes and the state words                                                    |
| #389  | section 4's geometry, section 8's restarts, section 10                                                              |
| #390  | sections 4 and 6: the gate, the belt, the collection                                                                |
| #391  | section 5 on the desktop and in the hub's Widgets page                                                              |
| #392  | section 4's focus view and section 8's orb focus                                                                    |
| #393  | section 7 as picked, the growth cap, exit and recovery                                                              |
| #394  | sections 3.7 and 11 (Area Design: the story is the subject there)                                                   |
| #395  | section 12, on a dev home; the owner's real-machine check after the install                                         |
