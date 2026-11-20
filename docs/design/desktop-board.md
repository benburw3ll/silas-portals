# The desktop board

> **Rejected on 2026-11-19**, never built: [ADR-0035](../adr/0035-the-desktop-board.md) gave way to [ADR-0039](../adr/0039-the-console-is-the-only-desktop.md), and the console ([`desktop-console.md`](desktop-console.md)) is the only desktop; the gate, its orbs and the belt this page builds on are removed. It is kept for history.

What the desktop looks like in the third layout mode, `board` (O16, [ADR-0035](../adr/0035-the-desktop-board.md)): every switched-on portal's widget back on the desktop with its full body, grouped by cluster on one monitor, bigger, behind the gate and its orbs; the hub in a large window of its own. This page is the authority for O16; no mockup exists. It builds on [the desktop scene](desktop-scene.md), whose gate, orbs, art and states it keeps, and names what it changes. `windows` and `scene` stay as built and are the way back.

## 1. Why, and what it changes

- **What the owner found** after using the scene (O12) on the installed build (2026-11-16): the hub's pages next to the gate were far too small to work in; the glance slots were of no use; things were remembered better when every widget was on the desktop at once. Wanted: the widgets' full views back, grouped, bigger, looking like background desktop widgets, the unwanted ones hidden; the orbs stay.
- **What it changes** in [the scene's owner decisions](desktop-scene.md#3-the-owners-decisions), for `board` mode only: 4 (glance slots: none), 5 (one in focus: every shown widget is on the desktop), 6 (the hub through the gate: the gate opens the plain hub window, large) and the idle state's "no large card" (section 8 there). Decisions 1 (one gate, bottom left), 2 (its drawn size), 3 (portals as orbs that never become overlapping windows: the board's windows never overlap) and 7 (the mood, the owner's renders as the art) stand, and so does 8: this page and ADR-0035 come before any code.
- **Where it sits:** v1, O16, after O12 (`docs/ARCHITECTURE.md`, "Roadmap"). The issues: core's mode and settings (#498), the shell's placement (#499), the scene page in `board` mode (#500), hide and show (#501), the scales (#502), the hub window (#503), and the check (#506).

## 2. Terms

| Term              | Meaning                                                                                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Board**         | The desktop in `board` mode: the gate and its orbs, a cluster panel per cluster, and every shown widget in its own window with its full body, placed by the shell. Never dragged.           |
| **Cluster panel** | One quiet glass panel behind a cluster's widgets, with the cluster's name in a band at its top (Home, Body, Mind & tools). The scene window draws it from a rect the shell computes.        |
| **Column**        | A stack of one cluster's widgets, as wide as its widest widget. A cluster taller than the board continues in its next column.                                                               |
| **Folded**        | A widget the board has no room for at full size: its window shows only its compact line, at the end of its cluster. The hub's Widgets page names it.                                        |
| **Left off**      | A widget with no room even folded (2 of 20 at the default scale on the owner's monitors): no window opens for it. The hub names it.                                                         |
| **Hidden**        | A widget the owner closed (`board.hidden`). Its portal still runs; no window opens for it; its orb is dimmed. Not the same as switching a portal off.                                       |
| **Shown**         | Switched on and not hidden: the board places it.                                                                                                                                            |
| **Entry**         | Activating the gate. In `board` mode it opens the plain hub window, large (section 6); in `scene` mode the hub screen, as built (ADR-0031), or the plain window when `scene.entry` says so. |

## 3. The placement rule

The shell computes the plan from the board monitor's work area and scale, in logical px, on every change; nothing of it is saved. The prototype's `placeBoard` (`apps/ui/src/prototype/board.ts`) is the rule as a pure function, and its `BOARD_VECTORS` are the vectors the shell's tests reuse (#499).

1. **The monitor:** `board.monitor`, by default the gate monitor (`scene.gate.monitor`).
2. **What is reserved:** the gate and its orb zone with the orbs' labels (`ScenePlan.zone` and its labels, `apps/desktop/src-tauri/src/layout.rs`), as the scene places them, with one orb per switched-on portal up to 12 (section 4).
3. **The board's area:** 24 px inside the work area's edges and 24 px clear of the zone. On a landscape work area (as wide as it is tall or wider), from the zone's right edge to the work area's right; on a portrait one, the full width above the zone. On a monitor other than the gate's, the whole work area less 24 px.
4. **Widgets, in order:** every shown widget, grouped by cluster: the clusters in their order (`CLUSTER_ORDER`, `apps/core/src/layout/settings.ts`: Home, Body, Mind & tools; a new portal goes to Body), the widgets in the owner's order within each (today the tidy order, `tidyOrder` in `apps/core/src/layout/tidy.ts`). The owner changes the order and the clusters in the hub's Widgets page, never by dragging (#498, #501).
5. **Sizes:** each widget's window as the shell measures it with its full body (compact off, whatever `compact` says for `windows` mode), times `board.scale` (section 5). Today every window is 402 logical px wide at scale 1 (340 px of content and 31 px of frame on each side: 14 px of shadow room, a 1 px border and 16 px of padding, `packages/ui/src/components/WidgetFrame.module.css` and `packages/ui/src/styles/tokens.css`; 362 px for a portal whose content is 300 px), so 502.5 px at the default 1.25. A widget taller than a column can be is capped to it and scrolls inside its window; one wider than the board is capped to it.
6. **Columns:** a column is as wide as its widest widget; widgets stack in it 12 px apart, in order; the next widget that does not fit starts the cluster's next column, 16 px to the right.
7. **Panels:** a cluster's panel holds its columns with an 8 px margin on the left, right and bottom and a 36 px name band at the top. Panels are 16 px apart.
8. **Clusters left to right, in rows:** each cluster's panel goes right of the one before it; one that would cross the board's right edge starts a new row, 16 px below the row's tallest panel. On a landscape work area a column may be as tall as the board allows (the board's height less 44 px), so the clusters sit side by side right of the zone. On a portrait one the shell takes the shortest column height, from the tallest widget up in steps of 8 px, at which every cluster fits, so the clusters form rows above the zone.
9. **Overflow:** when the widgets do not all fit, the fewest fold to their compact line (100 px at scale 1, times the scale), the last widgets in board order first, and each folded widget moves to the end of its cluster. Only when every widget is folded and the board still does not fit are the fewest left off, the last first, and the folding starts again without them.
10. **When it runs again:** a widget's size change, 800 ms after the last one (the settle the display changes use, `DISPLAY_SETTLE`, `apps/desktop/src-tauri/src/windows.rs`); a display change (section 8); and at once for a change of the hidden list, the scale, the order, the clusters or the set of switched-on portals. Until it runs, each window keeps its planned rect and a page that grew scrolls inside it, so no window ever covers another. A folded widget does not open on hover on the board.
11. **Never:** a widget over another, over the gate or the zone, or outside the work area; a saved place; a drag; anything chosen by AI.

**What the rule gives the prototype's vectors** (invented heights from 154 to 430 px at scale 1, both shapes, the taskbar at the bottom): at the default 1.25 the landscape board holds three 502 px columns right of the zone and the portrait one two columns per row, so 5 of 9 widgets fold on either; at 1.0 every one of the 9 is full on both (the landscape one with four columns); at 20 portals most fold whatever the scale, and at 1.25 two are left off on either shape. The owner looks at this in the prototype before anything is built (section 12).

## 4. Hidden and shown

- **`board.hidden`** is a per-widget list in core's layout settings, separate from the per-portal switch: a hidden widget's portal still runs (its jobs, alerts, Telegram commands and automations), and no window is opened for it.
- **Hiding:** the widget's own close control (`WidgetFrame`'s `onClose`, through `WidgetCloseContext`) calls the shell's `widget_hide`, which adds the calling window's portal to the list (ADR-0035 decision 7). The window closes and the board is placed again.
- **Showing:** a click on the orb of a hidden widget calls the shell's `scene_show` for that orb's portal, which takes it off the list; the window opens and the board is placed again. An orb whose widget is hidden is dimmed, with "Hidden" in its label's title.
- **Finding one:** a click on the orb of a shown widget calls the same `scene_show`, which writes nothing and tells that widget's window alone to outline itself for 1.2 s, nothing more (the scene cannot draw over a window it owns). A folded widget is outlined as it is; a left-off one has a dimmed orb, and its click does nothing but say "No room on the board" in its title.
- **Every switched-on portal has an orb** in `board` mode, in the belt's order (`scene.belt.order`), up to `MAX_BELT` (12); the belt limit (`scene.belt.limit`) applies to `scene` mode only. Past 12, the collection holds the rest, as built, and a click on one of its tiles does what an orb's click does. Nothing opens a focus view: `scene_focus` refuses in `board` mode.
- **The widget's other controls:** on the board a widget shows no pin and does not drag, even in edit mode; `widget_lock`, `widget_drag` and `widget_page` refuse in `board` mode.
- **The hub's Widgets page** lists every portal with its state on the board: shown, folded, left off or hidden, with a show and hide switch per widget (#501).

## 5. Bigger

- **`board.scale`**, 1.0 to 1.75, default 1.25: the zoom of every board widget's webview. The measured size and the column width scale with it (section 3).
- **`hub.scale`**, 1.0 to 1.75, default 1.15: the zoom of the hub window while the mode is `board`.
- Both are owner settings in the hub's Settings page with a live preview, kept in core and held across restarts (#502). In `windows` and `scene` modes every window, the hub's included, keeps a zoom of 1, as built.

## 6. Entry: the hub opens large

- **In `board` mode, activating the gate opens the plain hub window**, the one the tray opens (`open_hub`, `windows.rs`): the first time at 80% of the gate monitor's work area, capped at 1600 by 1000 logical px and at least 720 by 480, centred on that work area; after that at the place and size the owner left it, remembered in core per monitor setup (the key widget places use, `setup_key` in `layout.rs`). A place no longer on any monitor falls back to the first-time size (#503).
- **`scene.entry`**: `screen` (the hub screen, ADR-0031, the default, so `scene` mode enters as built) or `window` (the plain hub window, opened as above, when the owner sets it); `board` mode always uses `window`.
- Leaving is closing the window, as for the tray's hub; it is a normal top-level window (in the taskbar, above other apps while in use), not a desktop window.

## 7. States

| State                     | What the owner sees                                                                                                                                                                                                   |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Idle                      | The gate and its orbs bottom left; a panel per cluster with its name; every shown widget with its full body in its cluster's columns. No slots, no focus view, nothing over another thing.                            |
| A widget hidden           | Its window is gone and the board closes the gap; its orb is dimmed; its portal still sends its alerts and answers in Telegram. Its orb shows it again.                                                                |
| Folded widgets            | Their compact lines at the end of their clusters; the hub's Widgets page names them and says why ("No room on the board: hide one or lower the board scale").                                                         |
| A widget left off         | No window; its orb dimmed; the hub names it.                                                                                                                                                                          |
| Core offline              | As in the scene (ADR-0030 decision 7): the gate shows the fallback page and "Offline"; each widget window stays at its place and shows what its page shows without core; hide and show do nothing until core is back. |
| A portal needing setup    | Its widget on the board with the portal's own "Set up in the hub" body; its orb says "Needs setup".                                                                                                                   |
| The empty home            | The gate and an empty belt, no panel, no widget window; entry opens the hub, which says how to switch a portal on. Boots healthy.                                                                                     |
| A restart (shell or core) | The board as it was: placed again from the settings and the measured sizes, the hidden ones still hidden. Nothing was saved but the choices.                                                                          |
| A display change          | After the 800 ms settle the board is placed again on the new work area; on unplugging the board monitor, on the primary, and back on replugging.                                                                      |
| Board unavailable         | As the scene: the shell falls back to `windows` mode for this run and says so in the tray; the hub shows the reason and the switch.                                                                                   |

## 8. Monitors and scaling

- **Scaling:** at 100%, 125% and 150% the rule runs in logical px on the work area Windows reports, so every rect stays inside it; the board scale is on top of the display's. The prototype and `board.test.ts` check both shapes at each with the taskbar on each side.
- **The taskbar on any side** changes only the work area; the zone stays bottom left of it.
- **Unplugging** the board monitor moves the board, with the scene, to the primary; replugging moves it back (the scene's rule, `desktop-scene.md` section 10).
- **A board on another monitor than the gate's** (`board.monitor`) has no panels until a second scene window there is measured (ADR-0030's "revisit when"); its widgets are placed by the same rule, with no zone to clear.

## 9. Keyboard

- The orbs and the gate stay reachable as in the scene (`desktop-scene.md` section 10): once the scene window has the focus, the gate, then the orbs in order, each with a visible ring, its name and its state; Enter on a hidden widget's orb shows it, Enter on a shown one outlines it, Enter on the gate opens the hub window with the focus in its navigation.
- Each widget window keeps its own keys, as in `windows` mode; its close control is a button reachable by Tab.
- No board window takes the focus from the owner's app when it opens or moves (`SW_SHOWNOACTIVATE`, ADR-0010).

## 10. The look

- **Glass from `packages/ui`:** the panels use the window tokens (`--wb-window-border`, `--wb-window-radius`, a fainter fill than a widget's) and the muted text for the cluster's name; the widgets are their own bodies in the glass family, unchanged.
- **No new art.** The gate, the orbs and the machinery wear the scene's layers (`desktop-scene.md` section 11); the board adds no image and no animation.
- **Quiet:** the panels read as three background objects, not as windows; nothing on the board moves except when the plan changes.

## 11. Windows, tokens and memory (ADR-0035 decides)

- One scene window (gate, orbs, panels; its region now includes the panel rects, since a region clips painting as well as clicks) under the read-only `scene` token, as built; one window per shown widget under `plugin:<id>`, owned by the scene window so the group stays scene below widgets below every other app (ADR-0030's fact 1).
- Two new shell commands, each ending in at most one write the shell makes to core on an owner's click: `widget_hide` and `scene_show` (ADR-0035 decision 7). `widget_lock`, `widget_drag`, `widget_page` and `scene_focus` refuse in `board` mode. The `scene` token still writes nothing.
- Memory: ADR-0035 records the measured cost with 9, 12 and 20 shown widgets and the bar.

## 12. The prototype

`pnpm --filter @silas/app dev`, then `/prototype.html?board`: the plan drawn at logical px on the landscape shape (2560 by 1440) or the portrait one (1440 by 2560, the 2160 by 3840 monitor at 150%), with 9, 12 or 20 synthetic portals (`Example Portal 1` …), the board scale (1.0 to 1.75), the display scaling, the taskbar's side, and hiding a portal (the checkboxes, a widget's ×, or a click on its orb). The readout gives the work area, the zone, the board's area, the column height, and the folded and left-off widgets. The state is in the URL hash, so a link reproduces a view. Dev only: not a build input (`apps/ui/src/prototype/build.test.ts`).

## 13. The board (the acceptance matrix)

The milestone's validation issue (#506) checks every row on a dev home with nine portals plus a synthetic 10th and 20th, on both monitor shapes; the owner checks them on the real machine after the install.

| Row | Scenario                                   | Expected result                                                                                                                                              |
| --- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Switch to `board` and back                 | `cli layout mode board` (or the Widgets page) restarts core into the board; `windows` and `scene` come back as built the same way.                           |
| 2   | Idle with nine portals                     | A panel per cluster with its name; every shown widget full or folded, none over another, the gate or the zone; no slot, no focus view.                       |
| 3   | The placement numbers                      | The self-test's board stage measures the windows against the rule: columns 16 px apart, widgets 12 px apart, panels 16 px apart, all inside the work area.   |
| 4   | Overflow                                   | With 20 portals the last widgets fold first, at the end of their clusters, and the hub names every folded and left-off one.                                  |
| 5   | Hide from the widget                       | The close control hides it: its window closes, the board closes the gap, its orb dims, its portal still answers in Telegram.                                 |
| 6   | Show from the orb, find from the orb       | A dimmed orb's click shows the widget again; a shown one's click outlines it for a moment and moves nothing.                                                 |
| 7   | A widget grows                             | Its window keeps its rect and scrolls until the board is placed again, within a second; no window covers another at any moment.                              |
| 8   | Bigger                                     | `board.scale` 1.0, 1.25 and 1.75 and `hub.scale` 1.0 and 1.75 apply live and survive a restart.                                                              |
| 9   | Entry                                      | The gate opens the plain hub window at 80% of the work area (capped 1600 by 1000) the first time, then where and as large as it was left, per monitor setup. |
| 10  | Core offline, a portal needing setup       | The fallback page in the gate, "Offline" on the orbs, the widgets' own words; "Needs setup" on that portal's orb and body.                                   |
| 11  | Empty home                                 | No panel and no widget window; the gate opens the hub. Boots healthy.                                                                                        |
| 12  | Restart                                    | After a shell and a core restart the board is as it was, the hidden ones still hidden.                                                                       |
| 13  | Two monitors, 100%, 125% and 150%, taskbar | On both shapes and each scaling, with the taskbar on each side, nothing outside the work area; unplug and replug keep the board.                             |
| 14  | Z-order and focus                          | Panels below the widgets, all of them below every other app, none in Alt+Tab, Task View or the taskbar; no window takes the owner's focus.                   |
| 15  | Keyboard                                   | The gate and every orb are reachable from the keyboard; each widget's own keys work; its close control is reachable.                                         |
| 16  | Memory                                     | With 9, 12 and 20 shown widgets the private working set is measured against ADR-0035's bar (nine within 372 MB); hiding one frees its renderer.              |
| 17  | Boundaries                                 | No widget or scene page writes anything but `board.hidden` through the two commands; lock, drag, page and focus refuse; logs hold ids, counts and times.     |
| 18  | Board unavailable                          | With the scene window refused, the shell falls back to `windows` mode for the run, says so in the tray, and the hub shows the reason and the switch.         |
| 19  | Another board monitor                      | With `board.monitor` on the other monitor, the widgets fill its work area less 24 px, with no panels; the gate and orbs stay on theirs.                      |
| 20  | `scene` mode's defaults                    | A scene home that never saved a slot count shows none; `scene.entry` `screen` enters as built, `window` opens the plain hub window as in row 9.              |

## 14. Open, and what comes next

**Open** for the owner, with the default this page and ADR-0035 take until the owner says otherwise:

1. The default board scale (1.25): on the owner's monitors it folds about half of nine full widgets of the vectors' sizes (section 3); 1.0 shows them all. The owner looks in the prototype.
2. On a portrait monitor, whether the board may also use the space right of the zone (the rule puts it above the zone only).
3. A board on a monitor other than the gate's: no panels until a second scene window is measured (section 8).
4. Which widgets fold: the last in board order first, as the issue says, even when an earlier cluster's widget would free a whole column.
5. When even folding is not enough (the issue says only "fold"): the fewest are left off, the last first, with no window (section 3, item 9).
6. `hub.scale` applies in `board` mode only, so `windows` and `scene` stay as built; the owner may want it everywhere.

**Next, other issues:** a command bar on one hotkey that runs every portal's commands by typing (#504), and saving a finding from a hotkey or Telegram (#505).
