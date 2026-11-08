# The desktop scene

What the desktop looks like once it is one scene instead of nine windows (O12): a gate, a belt of orbs, a few glance slots, one focus view, and the hub's pages reached through the gate. The owner drew the direction on 2026-11-08 in four concept images, kept with the owner's files (they carry sample data and generated copy, so they stay out of the repo). This page turns the owner's decisions into decisions on the system the repo has, keeps the session's proposals as proposals to validate, and lists what is still open. Where it departs from a concept, it says so and why. The story's name for the place behind the gate is the Overlord Watchtower ([lore](../lore/chronicle.md), 2026-11-08); this page uses the system's terms.

## 1. Why, and what it replaces

- **Today** (N5 and N6, built 2026-11-08, waiting for the owner's use): one transparent window per widget (ADR-0010), a dock that tidies them into a column (#294), a one-line compact view that grows on hover (#295), and each body brought in step with the approved look (#356 to #364, `v1-screens.md` section 2). The nine bodies and the hub's pages are kept whole by this page.
- **The finding:** a column of rectangles is still a column of rectangles. An expanded body is a large card; two can overlap; every new portal adds one more window; nothing reads as one place. The dock was the smallest fix for the testing week, not the end state.
- **What this page supersedes,** once O12 lands and the owner switches the layout mode to `scene`: `v1-screens.md` section 2's column as the desktop's composition, and the per-widget window as the thing the owner arranges. **What it keeps:** the glass family, the tones, the compact line (it becomes every portal's free glance view), the nine bodies (they are the focus view), sections 3 and 4 of `v1-screens.md` unchanged in function, and the window mode itself as the fallback and the way back.
- **Where it sits:** O12 is part of v1, after O4 (the owner's call, 2026-11-08). The testing week starts on N6's desktop; the first two issues (the entry-model pick, the ADR) run beside the week and decide before any shell code is written; the v1 release waits for the owner to have used the scene (`../testing/release-gate.md`, gate 2).

## 2. Terms

These are the system's words for the scene. They go in issues, code and the hub; the story decorates them in the lore line only.

| Term            | Meaning                                                                                                                                                                                                                                 |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Scene**       | The desktop composition the shell shows when the layout mode is `scene`: the gate, the belt, the glance slots and, while one is open, the focus view. The other mode is `windows`, today's.                                             |
| **Gate**        | The anchored desktop object: the entrance to the hub's pages, and the socket the belt hangs on. Bottom left of the gate monitor by default, at a modest, fixed idle size.                                                               |
| **Orb**         | A portal's token in the scene: a glyph that reads as the portal (a table lamp, a door camera, a covered dish, a scale), its name, and a ring that carries its state.                                                                    |
| **Belt**        | The ordered, bounded set of orbs shown around the gate. The limit is a setting.                                                                                                                                                         |
| **Collection**  | Every portal with a widget, reached through the gate: searchable, ordered, where a new portal arrives. The belt is the part of the collection the owner equipped.                                                                       |
| **Glance slot** | One of a few fixed places (count is a setting; the concepts show three) that shows one glance view without hover. The owner picks what goes in each; empty is allowed.                                                                  |
| **Glance view** | A bounded, typed projection a portal offers for a slot: its compact line (every portal has this one), a still with a caption, a graph with a value, a due item. Portal scoped, versioned.                                               |
| **Focus view**  | One portal's full body in a reserved place, opened from its orb; one at a time; never over a slot or the gate's controls.                                                                                                               |
| **Entry**       | Activating the gate to reach the hub's pages (Widgets, Usage, Automations, Assistant, Settings, Design), which open inside the gate, grown a little. How each page stays legible there at the drawn size is the first issue's question. |

## 3. The owner's decisions

Fixed on 2026-11-08. An issue that finds one of these impossible parks with the reason rather than deciding differently.

1. **One gate, bottom left.** A large, elaborate gate is the desktop's anchor, and its preferred form emerges from the bottom-left edge of the screen.
2. **The gate keeps its footprint.** Idle, it is the size the owner drew: about two fifths of the screen, roughly 600 to 650 logical px across on the owner's monitors (the exact number is measured against the drawing in #385), never larger. On entry it may grow a little, and keeps its form and its bottom-left anchor. A separate full-size dashboard rectangle was rejected; so was a gate that doubles in size; and the designer's 432 px gate was too small (the owner, 2026-11-08).
3. **Orbs, not windows.** Portals show as recognisable orbs. As portals multiply they never become more overlapping windows; the whole set is organised through the gate.
4. **Some things show without hover.** A fixed set of glance slots shows information at a glance. The owner picks which portal views fill them. A new portal never takes a slot by itself.
5. **One in focus.** One portal's detail comes forward at a time, and it never covers a persistent view.
6. **The hub inside the gate.** Every function the hub's pages have today stays reachable through the gate, and the pages open inside it, as one composition with the orbs and the slots (the drawing's right half, confirmed 2026-11-08). The hub is the only place the owner changes some settings, so nothing is lost to gain the look.
7. **The mood:** blackened iron, aged brass, gothic tower architecture, violet energy, controlled ember-red branching circuits, switches, relays and truth-table machinery, and a small, busy Silas at AND/OR/IF-THEN mechanisms. Wicked, clever and playful; not horror.
8. **A redesign, planned first.** Nothing replaces the v1 implementation silently, and nothing is built before the decision issues below are done.

## 4. The surfaces (proposals to validate)

| Surface      | Job                                   | Bounds                                                                                                                                                                                                                                                                                                                                                               | States                                                                                    |
| ------------ | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Gate         | The anchor and the entrance           | Bottom left of the gate monitor; idle size as drawn (a setting, about 600 to 650 logical px across; the designer's 432 px is superseded); entry growth capped by a setting (proposed 1.11 times idle; the setting's hard maximum is 1.5)                                                                                                                             | idle, entered, core offline (the gate shows "Offline" and still opens the hub's fallback) |
| Belt         | Recognise and open portals            | At most N orbs (setting; proposed 6) in a reserved zone around the gate (the designer's zone of 560 by 616 and 496 by 632 logical px was drawn for a 432 px gate; #389 re-measures it for the drawn size); the rest in the collection; 56 px hit targets that never wander                                                                                           | each orb: live, needs setup, failing, offline, waiting for approval, off                  |
| Glance slots | Show chosen information without hover | A fixed count (setting; proposed 3) in a rail along the top of the gate monitor, fixed geometry per slot (proposed 356 by 120 logical px on the landscape monitor, 432 by 124 on the portrait one); one view each, or empty                                                                                                                                          | live, stale, needs setup, failing, offline, empty, urgent                                 |
| Focus view   | One portal's body, on demand          | One reserved place sized to the largest body (proposed 720 by 644 logical px on the landscape monitor, 800 by 672 on the portrait one), 40 logical px to the right of the orb zone when the work area allows (the landscape monitor), else above it (the portrait monitor, with the gate at its drawn size); one at a time; never over a slot or the gate's controls | open, closing, none                                                                       |

The **gate monitor** is a setting (default the primary monitor); the dock's monitor setting is its ancestor. **Geometry:** the shell owns it (ADR-0010's split stays: core keeps the choices, the shell measures and moves); every rectangle of the scene is inside its monitor's work area at 100%, 125% and 150% scaling, with the taskbar on any side. On a display change the scene is placed again after the same settle delay the widgets use today.

**The designer's measured proposals (2026-11-08).** The owner's designer measured the scene on the two monitors the owner uses (a 2560 by 1440 landscape, assumed at 100%, and a 2160 by 3840 portrait at 150%, which is 1440 by 2560 logical px), each with a 48 px taskbar at the bottom: a 432 px gate, a 480 px cap, three slots in a rail along the top, six equipped orbs in a reserved zone, and one focus stage starting 40 px to the right of that zone and ending 68 to 80 px above the taskbar, with no two rectangles intersecting (a generator checks the collisions). The boards, the layout spec and the generator are kept with the owner's files. They are the defaults #385's prototype starts from and the first test vectors for #389's geometry, not numbers to hard-code: the shell reads the real work area and scale and recomputes on every display change (section 10). **Superseded in part (the owner, 2026-11-08):** the gate is the drawn size, not 432 px, so the gate rectangle, the cap in pixels and the orb zone are re-measured in #389; the slot rail, the focus stage's shape, the 40 px rule, the taskbar clearance and the placement rule stand.

## 5. Glance views

A glance view is what a portal can show in a slot. The rules:

- **Every portal has the line view for free:** the compact line it already gives `WidgetFrame` (`CompactLine`: a tone dot, the name, one value, a state text). No portal needs a change to appear in a slot.
- **A portal may declare more shapes,** each bounded and typed: a **still** (an image with a caption and a state word; the doorbell's latest still), a **graph** (a sparkline with one value and one change; a weight trend), a **due item** (a title, a time, a state; the next meal). The shapes are a shared layout contract, so a slot never changes size for its content.
- **Content is a projection core serves,** not a widget rendering under a wider token: a slot reads only its own portal's view, under that portal's scope, and writes nothing. Live video never plays in a slot; a still can, and the live view stays in the focus view, where the portal's own code runs under its own token as today.
- **States identify the portal and say what happened,** in the words the compact line uses today (`COMPACT_STATE_TEXT`): "Set up in the hub", "Not responding", "Offline", "No data yet". A doorbell event uses plain, urgent words and never a story line.
- **One footprint, five states** (the designer's matrix of 2026-11-08, kept with the owner's files, checked for the still, the due item and the graph): a state changes a slot's content, never its size or place. The chip carries the shared state word ("Offline", "Needs setup", "Not responding", "No data yet", "Ready", and "Live event" for an urgent one); the headline and the detail line are the shape's own ("Camera offline" and "Last live state is not shown as current"; "Set up <portal>" and "Open Settings in the hub"; "<portal> unavailable" and "Open <portal> for details"; "No recent events", "No meal planned", "No measurements yet", each with a plain next step). A stale image or graph is never shown as current.
- **An urgent event changes only its own slot:** the headline is plain ("Someone at the front door"), with the time and one link, "Open live view", which opens the portal's focus view, where the portal's own code starts the live view under its own token. The slot itself calls no action, and the other slots and the belt do not move.
- **Choosing is the owner's action:** in the hub's Widgets page, pick a slot, a portal, then one of its views, with a preview, then apply; reorder, replace or clear. Whether one portal may fill two slots is open (section 13). A suggestion from Silas to change a slot is a proposal and waits for the owner's OK (#148).

## 6. Orbs and growth

- **Identity from the glyph and the name,** not colour alone. The set is the designer's ten silhouettes of 2026-11-08 (kept with the owner's files, drawn at 48 px in one colour, re-authored in the repo by the art issue): a table lamp (lights), a door camera, a covered dish (meals), a scale (weight), a wrist band with a pulse (recovery), a framed figure (physique), a broken chain (habits), a jar with a star (gratitude), an hourglass (usage), and a ring with a spark for a portal that declares none. The status ring, alerts and the focus outline are separate layers, never baked into a glyph. The name is always shown or one hover away; a state ring plus a word carries the state (the tones of `v1-screens.md`, section 1).
- **The belt is a hotbar, the collection an inventory.** The belt holds at most N orbs in a saved order (six proposed). Adding a 10th or a 20th portal adds it to the collection, with a short arrival cue, and changes neither the belt nor the slots until the owner equips it. The collection, as the designer's working prototype shows it: a grid five tiles wide, a search field (`/` focuses it), arrow keys between tiles, Enter opens, a gold focus ring on the current tile, an "Equipped" mark on the belt's orbs, each tile with its glyph, name and state, and a side preview with the portal's name, state and one Open button. Twenty portals in it added no desktop window.
- **Hover brings one orb forward; click or Enter opens its focus view.** Slow idle motion is allowed inside the budget (section 11); hit targets never move under the pointer.
- **No rewards, no shame.** Health, money and habit portals get the same ring and word as any other; an urgent doorbell event takes priority on its orb and in its slot with plain words.

## 7. Entry: the hub's pages inside the gate

The owner's decision (2026-11-08): the hub lives inside the gate, as one composition with the orbs and the slots, the way the drawing's right half shows it. The gate grows a little, and the six pages open inside the ring with their own navigation. The designer's three boards (kept with the owner's files) measured the alternatives at a 432 px gate: at that size the inside of the ring left only about 270 by 300 px for a form, which is why the designer proposed the interior taking over the view. At the drawn size the inside of the ring is about 450 by 500 px, enough for a one-column page with scrolling. #385 prototypes the in-gate hub at the drawn size on the real pages; the owner confirms each page there, or names the ones that need the fallback.

1. **Inside the gate** (the owner's decision). The gate swells to its cap, and the pages render inside the ring in a one-column layout that scrolls, with the navigation as part of the gate; the orbs and the slots stay where they are. How the shell draws it (the hub's own window shaped to the ring's inside over the scene, or another safe model) is the ADR's question, not the owner's: whatever it picks, the owner sees one continuous scene with no visible seam, and the desktop surface never inherits the hub's admin capability to make it easy.
2. **The fallback: the viewpoint moves in** (the designer's Model A). For a page that cannot be made legible inside the ring at the drawn size, opening that page lets the interior take over the view, and leaving backs out to the same scene. Used only where #385 shows it is needed, and recorded here page by page.
3. **Set aside:** the aperture (a panel beside the gate, the composition the owner rejected; it also cannot sit beside the gate on the portrait monitor) and the zoom at a 432 px gate (too small; the measurement that led to the fallback).

In every case: the entered hub's heading reads "Overlord Watchtower", the owner's name for the place (the concepts show it over the navigation), while "hub" stays the word in settings copy, errors, commands and docs; the gate's growth is capped by a setting; Escape, a close control and clicking the desktop leave; leaving restores the same composition and slots; the tray's "Open hub" keeps opening the plain hub window, which is the recovery route when the scene is down.

## 8. States

| State                    | What the owner sees                                                                                                                                                                                             |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Idle                     | The gate, the belt, the slots. No large card. The rest of the desktop is the owner's.                                                                                                                           |
| Orb focus                | One body in the focus view; slots and gate unchanged; the body's buttons work as in the widget today.                                                                                                           |
| Entered                  | The hub's pages inside the gate, grown at most to its cap; the orbs and the slots stay; a page on the fallback takes over the view and comes back on leaving.                                                   |
| Core offline             | Every slot and orb carries "Offline"; a slot's headline says what is missing ("Camera offline") and that the last state is not shown as current; the gate still opens the hub's fallback page; buttons are off. |
| Portal needs setup       | Its orb and any slot it fills carry "Needs setup", with "Set up in the hub" as the detail; the step itself is in the hub (it may name a command).                                                               |
| Portal failing           | "Not responding" on its orb and slot, with "Open <portal> for details"; the focus view shows the portal's own note.                                                                                             |
| Portal empty             | "No data yet" on its orb and slot, with the shape's headline ("No recent events", "No meal planned", "No measurements yet") and a plain next step.                                                              |
| Doorbell event           | Only the doorbell portal's slot changes: "Someone at the front door", the time, and "Open live view", which opens its focus view; nothing else moves.                                                           |
| Portal off               | Its orb leaves the belt and the collection shows it as off; its slots show empty with the portal's name.                                                                                                        |
| Empty home               | The gate, an empty belt, empty slots that say how to add a portal, and the hub reachable. Boots healthy.                                                                                                        |
| Shell or core restart    | The scene comes back as it was: belt order, slot choices, focus closed.                                                                                                                                         |
| Scene unavailable        | The shell falls back to `windows` mode for this run and says so in the tray; the hub shows the reason and the switch.                                                                                           |
| Locked or shared desktop | Open (section 13): whether a still from a camera shows while the session is locked, and whether slots can be blanked on demand.                                                                                 |

## 9. Windows, tokens and security (the ADR decides)

ADR-0010 chose one window per widget, measured memory (about 34 MB of private working set per window, 600 MB for nine on the private metrics), and rejected several widgets in one window because per-widget z-order, click-through on transparent areas and dragging between monitors get hard. A widget window runs under a `plugin:<id>` token and may call four shell commands for its own window; the hub runs under `admin` and may call none (ADR-0027 keeps both). The scene changes what a window is, so a new ADR supersedes or narrows ADR-0010 after a spike measures the candidates:

- **A. A scene window plus portal windows.** One transparent window per monitor that has the scene, under a token that can read the plugin list, each portal's state and its glance views and nothing else; the focus view and any slot that runs a portal's own code are separate windows under `plugin:<id>` tokens as today. Few windows, per-portal isolation kept, two window kinds to keep at the bottom and in step.
- **B. Everything in one window under one token.** Rejected before measuring: a portal's code would run under a scope that sees every portal ("Built for one, ready for two" rule 11 in `AGENTS.md`, applied by ADR-0026), and one renderer fault would blank the whole desktop.
- **C. Today's windows, arranged into a scene.** A backdrop window for the gate and belt art, and one window per widget placed by the shell as slots and focus. Nothing new in tokens; twenty portals would be twenty windows, which ADR-0010's numbers rule out, so at most a transition.
- **D. Several webviews in one window.** Tauri's unstable multi-webview feature (#295 passed on it); re-checked at the spike's Tauri version, with its process and token story.

What must hold whatever is chosen: per-portal tokens for anything that runs a portal's code; no portal reads another's data except through core's declared contracts; writes only from an owner action; the fallback page while core is down; `WS_EX_TOOLWINDOW` and the bottom of the z-order for every desktop window; no focus taken from the owner's app; the self-test covers each window kind; and the memory bar on the private metrics with nine portals, then twenty.

## 10. Monitors, scaling and input

- **One gate monitor** (setting), the slots on it; whether slots may sit on a second monitor is open. Unplugging the gate monitor moves the scene to the primary, whole; replugging puts it back, as widget places do today (`layout.rs`, `resolve`).
- **Scaling:** 100%, 125% and 150% on the same desktop, text sharp, no rectangle clipped.
- **Input:** hover brings an orb forward without taking the focus; click, Enter and Escape work from the keyboard once the scene has the focus (a keyboard path into the scene exists, and the hub remains the full keyboard route); transparent areas of a window pass clicks through to the desktop only where the ADR says it is safe; Win+Shift+W hides and shows the whole scene; Alt+Tab, Task View and the taskbar show none of it.
- **Arranging:** the owner moves the gate between monitors and corners from the hub, not by free drag; the tray's "Arrange widgets" and "Tidy widgets" apply to `windows` mode only.
- **Placement rule** (the designer's, proven in #389): read the work area and the scale and compute in logical pixels; anchor the gate to the work area's left and bottom padding, shrinking it only when the work area is too small; reserve the orb zone before placing anything else; put the focus view to the right of the zone when the work area is wide enough (the zone's right edge, 40 px, the focus width and the right padding), else above the zone with at least 24 px of clearance; when three readable slots cannot sit side by side, use a vertical rail or a slot switcher, never a wrap into the focus view or the gate; on every recompute (scaling, orientation, taskbar, monitors) keep the owner's chosen belt and slot assignments and move only the surfaces.
- **Keyboard order,** once the scene is activated: the slots' controls, the gate, then the equipped orbs, in a stable order, each with a visible ring, its name and its state. Activating an orb moves the focus to the body's heading or first action, and Escape returns it to the orb. Entering moves the focus into the hub's navigation; leaving returns it to the gate. No focus is trapped in a non-modal view, and no desktop surface takes the focus from the owner's app.

## 11. Look and motion

- **The glass family is the basis** (`packages/ui`, `v1-screens.md` section 1): gold for the one primary action, the tones with their words, the number font for numbers. The gate, the orbs and the machinery are code-native art (SVG, CSS, at most one canvas layer per window) on those tokens; generated concept art is a reference, never an asset.
- **The art depends on O8 only for theming.** The scene ships its own art as the default look and declares art slots (#94) so O8's themes can re-skin it later; it does not wait for the theme system (#89 to #91). The performance numbers of #163 apply now: animated layers at 30 fps at most, paused while hidden, covered, on battery, locked or under reduced motion; at most one canvas layer per window; a still fallback for every animated layer.
- **Plain where it matters:** camera stills, graphs, text fields, confirmations, approvals, errors, health, money and anything urgent carry no decoration over them and no story in their words (`docs/brand.md`, "Where to keep it plain"). Silas's machinery is idle art and a view of what is running; it never presents Silas as a second agent or as menacing.
- **The orb glyphs** are vector and one colour, authored for 48 px with 3.5 to 5 px strokes, inside a 56 px hit target; the status ring, alerts and the focus outline are separate layers; any smaller use gets a separate simplified drawing, never a shrink. They identify a portal and carry no score, reward or judgement.

## 12. Done when (the acceptance matrix)

The milestone's "done when", scenario by scenario. The last issue of O12 checks every row on a dev home with nine portals plus a synthetic 10th and 20th; the owner checks them on the real machine after the install.

| Scenario                                  | Expected result                                                                                                                                                              |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Idle desktop                              | The gate bottom left, the belt, the chosen slots; no overlap; the rest of the desktop usable.                                                                                |
| Hover an orb                              | One orb comes forward; nothing else moves.                                                                                                                                   |
| Open and switch focus                     | One body in the focus view; opening another closes the first; neither covers a slot or the gate's controls.                                                                  |
| Add a 10th and a 20th portal              | Both are in the collection and findable by search; no new window or card; the belt and the slots unchanged.                                                                  |
| Choose a slot's view                      | A preview, then the chosen view; the choice survives a core and a shell restart.                                                                                             |
| Enter the gate                            | The gate grows at most to its cap; every hub page opens inside it and its forms are usable (a page on the fallback is named in section 7); leaving restores the composition. |
| Core offline, portal needs setup, failing | Plain state words, no false live data, a way into the hub's settings.                                                                                                        |
| A doorbell event, a proposal              | The event is plain and prompt on its orb and slot; the proposal still waits in the inbox for the owner's OK.                                                                 |
| Two monitors, 100% and 150%               | Everything on screen, sharp, with no lost click target; unplug and replug keep the scene.                                                                                    |
| Reduced motion, all day idle              | No required animation; every state readable; CPU, GPU and memory inside the budget; memory on the private metrics with nine, then twenty portals.                            |
| Scene unavailable                         | The shell falls back to `windows` mode and says so; the hub opens from the tray.                                                                                             |
| Keyboard                                  | An orb, the focus view, the slots' choices and entry are reachable without a mouse.                                                                                          |

## 13. Fixed, free and open

**Fixed** by this page: the terms, the owner's eight decisions, the four surfaces and their jobs, the glance view rules (free line view, typed shapes, projections under the portal's scope, no auto-claim, plain states, one footprint across states, an urgent event changes only its own slot), the belt and collection behaviour (search, keyboard, the equipped mark, the side preview), the glyph set, the state table, the placement rule and the keyboard order, what must hold in the ADR, the plain-where-it-matters rule, and the acceptance matrix.

**Free** for the builder: exact sizes and spacing within the caps, the glyphs' refinement, the arrival cue, the approach animation within the budget, the collection's styling, and anything the concepts and boards show that this page does not name (their numbers, dates, copy and camera scenes are synthetic).

**Proposed by the designer, not yet decided:** three slots, six equipped orbs, the slot and focus shapes, and the placement rule (section 4). The 432 px gate and the rectangles derived from it are superseded by the drawn size (the owner, 2026-11-08) and re-measured in #389.

**Open,** decided by the issues named in section 14 and recorded here when decided:

1. The gate's exact idle size against the drawing, the growth cap's default, and which pages, if any, need the fallback (section 7): #385 measures on the real pages and the owner confirms.
2. The slot count's default (three proposed, shown to fit both monitors), whether a slot may be empty by default, and whether one portal may fill two slots.
3. The belt limit's default (six proposed), the order rule, and the arrival cue.
4. Hover-preview or click-open for the focus view. (Where it sits is now the placement rule in section 10, proven in #389.)
5. Slots on a second monitor, and what happens when the gate monitor goes.
6. A camera still in a slot: opt-in, and what shows while the session is locked or the desktop is shared.
7. The window model (section 9). The boards do not settle it: the recommended entry model works with a separately scoped hub window behind the transition or with a scene handoff, and the seam between the desktop surface and the hub's admin window is the ADR's to decide and measure.
8. What is an authored asset beyond the vector glyphs (the gate's art, any bitmap), with the always-on budget.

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
