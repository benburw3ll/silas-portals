# The v1 screens

> **Partly history.** Since [ADR-0039](../adr/0039-the-console-is-the-only-desktop.md) (2026-11-19) the console is the only desktop, designed in [`desktop-console.md`](desktop-console.md). Where this page names `windows` mode, the dock, compact widgets and their compact line, the gate and its ring, the door, the belt, orbs and sockets, it describes removed parts and is kept for history; the widgets' bodies, Automations and Proposals stay current.

What the desktop widgets, the Automations page and the Proposals inbox look like in v1, decided so that the issues that build them (#294, #295, #159, #148, #293, #290) need no guessing. The owner approved three mockups on 2026-11-07 (kept with the owner's files; they carry sample data, so they stay out of the repo), and this page turns them into decisions on the design system the repo has. Where it departs from a mockup, it says so and why.

Everything here is built on `packages/ui` as it is: the `glass` family, its tokens and its components. The purple lab backdrop, the circuit lines and the "Lab console" title in the mockups are theme work, which is O8 (#89); v1 keeps the glass surfaces and takes the lab only in words.

## 1. The look, in one place

- **One family.** The hub and every widget use `glass` (`data-wb-family="glass"`): translucent dark surfaces, white text in four strengths, frosted blue glass (`control.primaryGlass` with its edge and ink; `control.primary` is the solid `#5b8cff`) for the one primary action in a view. No new tokens or families in v1.
- **Tones mean the same everywhere.** `good` (green): on, success, approved. `warn` (orange): unavailable, needs setup, expiring soon. `bad` (red): failed, not responding. `info` (blue): live, running. `neutral`: skipped, declined, off. A coloured dot or chip carries the tone; the word next to it carries the meaning, so colour is never the only signal.
- **Numbers in the number font** (`font.number`): weights, kilocalories, percentages, counts, times. Words in `font.ui`.
- **One primary button per view** (`Button variant="primary"`): Approve, Confirm, Dry run, Live view, Reflect. Everything else is the default button.
- **Chips.** The mockups use small rounded chips for streaks ("12 days"), counts ("3 waiting"), and states ("Live", "Unavailable", "6 days left", "Draft"). `packages/ui` gets one `Chip` component (`tone`, optional glyph, text), shown in the gallery, and every chip on these screens is that component.
- **Section headings** in the hub (HOME, BODY, MIND & TOOLS, WAITING, HISTORY): small capitals, letter-spaced, a thin rule to the right, as a `.section` style in `Hub.module.css`. No icons in v1.
- **Words.** The owner's terms from `AGENTS.md`. Empty states use the owner's terms too, plainly (#1441): "No automations yet.", "No proposals waiting for your OK." Headings, health, money, warnings and anything the owner decides on stay plain. The assistant is shown by the name the owner chose, never a hard-coded "Silas".
- **Narrow widths.** Every multi-column layout below becomes one column under 900 px, in the order given.

## 2. Desktop widgets (#294 dock, #295 compact)

Superseded by ADR-0039 (2026-11-19): the dock, the pin and the fold are gone, and this section is history. Its table below is still the spec of the one-line words (a value, a state text, a tone) that a portal's own `line` glance view carries (`packages/sdk/src/glance.ts`); today only Red Light declares one, and every other portal's rail row and Glance tile show the free `line` view, its state words and daily line.

The mockup shows the nine widgets in three clusters, each with a heading: **Home** (Lights, Ring), **Body** (Meals, Weight, WHOOP, Physique, Quit That), **Mind & tools** (Gratitude, Usage). On the desktop each widget is its own window (ADR-0010), so the clusters are an order, not a frame:

- **Cluster is a layout setting per widget** (`home`, `body` or `mind`), kept in the layout store beside places and locks, with core's default table (hue, ring, echo, presence and red-light → home; meal, weight, whoop, physique and quit-that → body; deals, github, people, photos and todo → mind, whose heading reads "Mind & tools"; a portal the table lacks → body, so a new portal adds its line). The hub's Widgets page shows the three clusters with their headings and lets the owner move a widget between them. This is an addition to #294's layout setting, and the only place the cluster lives: no manifest field.
- **The dock (#294) stacks in cluster order, then by name:** Home at the top of the column, then Body, then Mind & tools. The second column, when the first overflows, continues the same order. No heading windows.
- **Full widget anatomy** stays `WidgetFrame`: the title, the status line under it (today's subtitle), on the right a streak chip where the portal has one (Meals' plan day, Gratitude's and Quit That's day counts) and the pin. The bodies in the mockup are the target for each portal: Lights as room rows with a toggle and a brightness bar each; Ring with the live still, the three latest events and Live view / Snapshot / History; Meals as a check row per meal with its kilocalories and the day's bar; Weight as four `Stat`s (current, 7-day, 30-day, since start) over a sparkline; WHOOP as three `Dial`s (recovery, strain, sleep) over the 7-day bars; Physique as the three latest photos as thumbnails, the score and the four part scores as chips; Quit That as a row per habit with its 14-day bar, today's amount and its change; Gratitude as the three prompts with their answers and the primary Reflect button; Usage as a block per account with its two bars. Each portal brings its body in step in its own PR (N6: Lights #356, Ring #357, Meals #358, Weight #359, WHOOP #360, Physique #361, Quit That #362, Gratitude #363, Usage #364); none of this blocks #295. The mockup is the direction, not a pixel target (the owner, 2026-11-07): the words, the anatomy and the tones hold, the rest is the builder's. Meals has no kilocalories in its data, so #358 counts items done of due until the plan carries them. Since [ADR-0043](../adr/0043-the-meal-plan-is-a-list-of-foods.md) (O24) the Meals body is one list of foods with folders drawn in place, and "N of M" counts foods, not meals. The owner edits that list in place, with no AI: a food added, a folder made, renamed or removed, a food dragged into a folder or out of it (#786).

### The compact line (#295)

One line, 40 px tall, the full widget's width: a tone dot for the portal's state, the name, **one value** in the number font, and a short state text in muted type. It is the full card's header row, so expanding reveals the body under a line that does not move.

| Widget    | The value                                     | The state text                                    |
| --------- | --------------------------------------------- | ------------------------------------------------- |
| Lights    | rooms on, as "3 of 4"                         | the brightest room's name and level, or "All off" |
| Ring      | battery, as "82%"                             | the latest event and its time, or "Quiet"         |
| Meals     | kilocalories logged, as "1,510"               | "3 of 4 meals" and the plan day                   |
| Weight    | today's weight, as "181.6 lb" (plain: health) | the 7-day change, or "last weighed Tue"           |
| WHOOP     | recovery, as "78%"                            | "Strain 12.4 · Sleep 7h 42m"                      |
| Physique  | the latest score, as "7.8"                    | "Check-in #14" and its day                        |
| Quit That | the longest streak, as "28 days"              | the first habit's amount today                    |
| Usage     | the 5-hour window left, as "34%"              | "Resets 10:15 PM"                                 |

Every value comes from what the widget already fetches: no new endpoints. When a value has no data, the slot shows "--" (the `Stat` convention).

**Offline and empty:** the name stays; the value is "--"; the state text says why, with the tone on the dot: `needs-setup` → "Set up in the hub" (warn; the step itself is shown in the hub, never on the desktop, since it may name a command); `failing` → "Not responding" (bad); core unreachable → "Offline" (the `StaleBadge` word, neutral); set up but nothing stored yet → "No data yet" (neutral).

**Growth:** the mouse enters (150 ms) and the body appears under the header, the window growing away from the dock edge (#295's shell rule); the mouse leaves (600 ms) and it folds back. The header does not change between the two states, so nothing jumps. 120 ms opacity on the body; none under reduced motion.

## 3. The Automations page (#159)

- **Where:** a hub page "Automations", in the top navigation between Usage and Assistant (Widgets · Usage · Automations · Assistant · Settings; Design stays last as the gallery).
- **Header:** the page title "Automations" in the page's plain `h1`, and the lead line "What runs on its own, with no AI: a trigger, its conditions, its actions." The mockup's "New automation" button is left out: in v1 an automation is made by asking the assistant (#293) or with `cli`, never from this page (#159's boundary), so the header's right side is one muted line: "To add one, ask the assistant."
- **Groups:** three columns, **Home**, **Body** and **Mind & tools** by the widgets' clusters, each portal a subheading inside its cluster with its automations under it, then a fourth column **Yours** for the owner-made ones (`source` is `owner` or `proposal`). A cluster with no automations is left out. This keeps #159's "grouped by owner" and adds the cluster order so the page reads like the desktop.
- **A row, collapsed:** the title in bold; under it the one-line `summary` from core, in the sentence form the issue gives ("When the doorbell rings, if the sun is down: light a room for 5 minutes"), the same words Telegram shows (the mockup's arrows are not used, so the two doors never disagree); the `Toggle` on the right; a last-run line below: a tone dot, the time, the outcome word ("Success", "Skipped", "Failed") and, for a skip or a failure, its reason.
- **Unavailable:** the toggle is disabled, a warn chip "Unavailable" sits by the title, and the reason takes the last-run line in warn type ("Needs a location for sunset. Set it in Settings." with Settings as a link). A portal's rule that is unavailable and off waits in the closed "more can be set up" fold instead, with its portal's name, no chip and its reason in muted type (#1441).
- **A row, expanded** (click anywhere on it; one open at a time; the open row has the family's focus ring as its border, which is the mockup's gold outline): **Parameters** as a label and control per param (number → `Slider` with its value box, switch → `Toggle`, time → a time field, choice → a select filled from its `from` action), saved on change with a small "Saved" in ok type; a **Dry run** button (primary, with a play glyph) whose result, #158's explanation, appears in a muted block under it; **Run history**, newest first, the last 20 rows as outcome word with its dot, time, and the reason or skip count. Owner-made rows add a text button "Delete" that asks inline once.
- **Empty:** "No automations yet. Ask <the assistant's name>: when this happens, do that." A portal's rule that can't run until a value is set, and is off, waits under one closed line below the rest ("5 more can be set up", #1441).
- **Telegram `/automations`:** the mockup's phone pane is the reference: one line per automation, "✅ Arrive home lighting" or "⏸ Sunset ambience", each with one button that switches it the other way; at most 20, then "more in the hub". One that isn't available keeps its button and answers with the reason and a pointer to the hub, as #159 says.

## 4. The Proposals inbox (#148, #293, #290)

- **Where:** the top of the Assistant page, a full-width **Inbox** section (not a page of its own: it is one card pattern of that page, as #148 says), titled "Inbox" with a count chip ("3 waiting"). The Assistant tab shows a small gold count when anything waits.
- **Three columns:** **Waiting** on the left, the **selected proposal** expanded in the middle, **History** on the right. The mockup's "Pending" and "Review" columns are these two: every pending proposal is a compact row in Waiting, and the one the owner clicks is the expanded card. By default the oldest-expiring one is selected.
- **A waiting row:** the title, the change line under it (an automation's summary, or the rule's text), a chip with the time left ("6 days left"; warn tone under two days), and a chevron.
- **The expanded card:** the title; the expiry chip; **Why the assistant suggested it** (the proposal's `why`); **Change** (the change line, and for an automation its params as a read-only list); the buttons **Approve** (primary), **Edit**, **Decline**. Approve applies and moves it to History. Edit opens a form from the kind's schema in place (a rule: its text; an automation: the summary with its params), and saving makes a new proposal that supersedes this one. Decline moves it to History. The UI word is "Decline"; the state in the table and the API stays `rejected` (a contract).
- **Your requests:** a draft the owner asked the assistant for (#293: "here is the draft, Confirm?") and a rule change with its preview (#290) appear in Waiting too, labelled with a neutral chip "Your request", with **Confirm** (primary) and **Cancel** instead of the three buttons. They are read from the confirm module's pending rows through a small admin endpoint that #293 adds, never from the proposals table: #148's rule that an explicit request never lands in the inbox is about the table, and holds.
- **History:** the last 30 days, at most 20 rows, each a tone dot and word ("Approved" good, "Declined" neutral, "Expired" neutral, "Failed" bad with its reason), the date, and the change line.
- **Empty:** "No proposals waiting for your OK."
- **The Telegram message,** the one layout for a proposal (#148), a draft (#293) and a rule change (#290): line 1 the title in bold; line 2 "Why: …" for the assistant's own proposals, left out for the owner's requests; line 3 "Change: …", the same change line as the hub; line 4, muted, "Expires in 7 days" for a proposal, or the dry run's one-line result for a draft, or "as it is → as it would be" for a rule change; then one row of buttons: **Approve · Edit · Decline** for a proposal, **Confirm · Cancel** for a draft or a rule change, through #86's confirm module and within its 64-byte button data. After a press the message is edited to its result ("✅ Approved", "Declined", "Expired", "✅ Confirmed", "Cancelled") and the buttons go, as #86 does today.
- **Not in v1:** the chat pane on the right of the mockup. Web chat is O7 (#101); until then the hub links to Telegram.

## 5. Fixed, and free

**Fixed** by this page: the words (labels, state words, empty lines), the anatomy of each card and row (what it holds, in what order), one primary action per view, what each tone means, no new tokens or families, the Telegram button sets, the compact line's four parts and the table of values.

**Free** for the builder: spacing and exact widths, glyphs, how a column collapses, the animation inside the limits above, and any body detail of a widget that the mockup leaves open. A builder who finds a decision here impossible in the code as it is parks the issue with the reason rather than deciding differently.

## 6. Where each decision lands

| Issue       | What it takes from this page                                                                                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #294        | cluster order for the dock; the cluster setting per widget with core's default table; the clusters on the hub's Widgets page                                                            |
| #295        | the compact line's anatomy and the nine values; offline and empty states; growth that keeps the header; streak chips; the `Chip` component and the `compact` behaviour in `WidgetFrame` |
| #159        | the tab's place; the header without a New button; cluster columns plus Yours; the row, unavailable, expanded and empty states; the Telegram list                                        |
| #148        | the Inbox section with its three columns; the words and states; "Decline" over `rejected`; the expiry chip; History; the empty line; the Telegram message; the tab count                |
| #293        | the owner's drafts in Waiting with Confirm and Cancel, through a small endpoint on the confirm module; the draft message as the proposal layout                                         |
| #290        | the rule-change preview message as the proposal layout with Confirm and Cancel                                                                                                          |
| each portal | its full body brought in step with section 2, one PR each, after #295: #356 to #364 (N6)                                                                                                |

## 7. The hub's menu (#582)

The hub as it is (`apps/ui/src/hub/Hub.tsx`) is a row of tabs (Widgets, Usage, Automations, Assistant, Settings, and Design in a dev build) over one column capped at 760 px (`.main` in `Hub.module.css`); the Widgets page is a long stack of cards, a portal's settings are spread over Widgets and Assistant, and an off portal is one toggle among many. From the owner's findings of 2026-11-16 (notes 6, 8 and 9): the menu must scale with the number of portals, use the wide screen, make an off portal easy to find, and put each portal's settings in one place, in the look of the new gate (#580, the tower door).

The pick is **the workshop wall**: the door's shelf turned upright as a rail of sockets, portals as orbs in sockets over name plates, and a page per portal beside a list of the others. The mockup was a dev-only page in `apps/ui` (`hub-wall`), removed once the direction was built (#738); it was **exact in layout, approximate in copy**, and its data was invented. Its captures, kept with the run's files rather than the repo: `hub-wall-<page>-<width>x<height>.png` for `portals`, `portal` and `desktop` at 1440×960, 1100×760 and 960×600, `portals` at 720×480, `portals-many` at 1440×960, `portal-setup`, `silas`, `automations`, `usage`, `settings` and `system` at 1440×960. The other direction, the ledger, stays on the branch `design/hub-menu-sidebar` for the owner to compare.

**As built** (2026-11-17: #613 the rail and the seven pages, #614 the Portals page, #616 a portal's page, #617 off portals in the scene's collection). The design below holds; each place the build differs says "As built" with its reason. Every control of the old hub is still reachable and sends the same request. The parts a later builder reuses: `PortalOrb`, `PortalRow` and `Panel` (`apps/ui/src/hub/PortalParts.tsx`), `Lever` (`@silas/ui`), `portalState` and the shelves' rules (`hub/wall.ts`), `hubRoute` and `portalHref` (`hub/route.ts`), and `usePortalSwitch` (`hub/PortalsPage.tsx`). **Since #733 and #738** the orb is `PortalMark`, `Lever` is gone and every switch is `@silas/ui`'s `Toggle`, and the scene has no collection.

### The rail and the seven pages

- **Pages, in this order:** Portals, Desktop, Automations, Silas, Usage, Settings, System. In a dev build the design system's gallery stays as an eighth link, **Design**, after System; a built hub has none (#587).
- **The rail** replaces the tab row: a column on the left, the full height of the window, 196 px wide with each page's icon in a 40 px socket and its name beside it (links 44 px high) from 900 px of width; under 900 px it is 64 px of sockets alone, each link keeping its name for a screen reader (visually hidden) and a `title`. The current page's socket is lit violet; the rest are brass. The nav keeps `<nav aria-label="Hub pages">` and `aria-current="page"`.
- **At the rail's head** the brand ("Silas Portals", or the scene's heading on the hub screen); **at its foot** the build line and, on the hub screen, the Leave control (`aria-label="Leave the hub"`). Escape still leaves on the hub screen, and the focus still starts on the current page's link. `TelegramNotice` stays above the page, at the top of the wall.
- **The waiting count** (`WaitingCount`, the inbox's pending proposals) moves from the Assistant tab to the Automations link, as a gold stud with the number (and "waiting" for a screen reader); none waiting, no stud.
- **The wall** is the rest of the window: no 760 px cap. A page is at most 1,320 px wide with 28 px sides (20 px under 1,100 px, 16 px under 900 px). Pages of cards lay them in columns from 1,100 px (CSS columns of 320 px or more); one column under 900 px.
- **Type:** 14 px body, 13 px smallest, 24 px page titles, 13 px engraved capitals for shelf and panel titles. Controls 32 to 36 px high; the blue button 44 px.
- **As built (#937):** **Alerts** is the rail's second page, after Portals (`#/alerts`, a bell glyph), so the rail has eight pages. It holds what the Silas page's Alerts card held: the delivery strip (Telegram's state, the hourly limit and the retry window), the owner's own alerts, and each portal's alerts as compact rows that open to their options, with an × that removes one (Undo, and Restore from the "Removed" fold). The Silas page lost its Alerts card (`AlertsPage.tsx`). Since #1441 the page opens on the alerts: Telegram's state shows at the top only when it can't send, and the hourly limit and the retry window sit under the lists in a closed "Limits" fold.
- **As built (#152):** **Memory** follows Silas (`#/memory`, a note glyph), so the rail has nine pages. It lists Silas's memory facts by portal (General first), each with where it came from, how sure Silas is now, when it was last confirmed, a Pinned chip and an amber Stale chip, and Pin, Still true, Edit (words, portal, class) and Forget; filters for portal, source and pinned or stale, a keyword search, an Add a fact card, Export as JSON, and "Forget everything…" typed to confirm under the note that old backups keep forgotten facts until they rotate out. While the profile has an "about me" text not yet turned, a card "Turn about me into facts" splits it locally into pieces the owner edits, drops and pins; Save is that card's blue button (`MemoryPage.tsx`, its calls in `memoryApi.ts`). **Since #1440** Memory owns "About me": the card is titled "About me" and carries the one sentence every page gives it, and the "Send with every message" switch that was on the Silas page, beside the button that turns it into facts. Settings keeps the text's box with the same sentence, and once the text has become facts it shows "Your “about me” is now facts in Memory." with a link there in place of the box.

### The Portals page

- **Head:** the title "Portals" and "<on> of <all> switched on"; on the right a filter **All · On · Off · Needs you**, each with its count (a `radiogroup` named "Show"; "Needs you" is a portal that is on and needs setup or is failing), and from twelve portals up a search field "Find a portal" that matches names. Search and filter combine; nothing matching says "No portal matches."
- **Shelves:** one shelf per cluster, in the order Home, Body, Mind & tools, then "Not on the desktop" for the portals without a widget. A shelf's head is its name in engraved capitals, a brass rule, and on the right "<n> portals, <m> off" (the count only on a shelf of tiles three or more long, and always over compact rows). An empty shelf is left out.
- **A tile:** a 72 px socketed orb over a name plate holding the name (16 px, 600), the state word (13 px, 600, in its tone) and the lever. An off portal's orb is unlit and its plate dim, but the tile stays in its place. The name is the link to the portal's page; the lever switches the portal on or off from the tile (`PATCH /v1/plugins/switches/<id>`, as `PortalsCard` does today, with its "Saved. Core restarts…" line).
- **State words,** as the compact line's (section 2): Ready (good), Set up in the hub (warn), Not responding (bad), No data yet (neutral), Off (neutral); "on after the restart" and "off after the restart" while `on` and `running` differ. **As built** (`portalState` in `hub/wall.ts`): "No data yet" is never shown, because nothing the hub reads (`/v1/plugins/switches`, `/v1/portals/status`) says so; a portal that is on and whose status is not read yet (a slow or failed read) says "On" in a neutral tone, so the page never claims Ready unseen.
- **Glyphs:** **As built**, each orb's glyph is `glyph` on `GET /v1/plugins/switches` (#614; an older core sends none and the orb shows the generic glyph). The Desktop page's belt editor shows the same glyphs.
- **Packing:** tiles are 150 px or wider (132 px on a wall under 800 px) with 12 px gaps, so the wall has floor((width + 12) / (min + 12)) columns: 7 at a 1440 px window, 5 at 1100 and 960, 4 at 720. A shelf spans as many columns as it has portals, at least 2 and at most the wall, so short shelves share a row. This needs the wall's width in script (a `ResizeObserver`), not CSS alone.
- **Compact rows:** when the window is under 700 px high or there are more than 21 portals, the shelves become rows: each portal is the master list's row (a 30 px orb, the name, the state word always shown, the lever), the rows laid in columns of 264 px or more under the same cluster headings. The rule is a pure function of (window height, portal count), never of the filter or the search, so the page does not change density while typing.
- **Since #702:** the page is a table in the console's look (`PortalsPage.tsx`): every portal grouped by cluster, a row each with its glyph, its name, its state word, its line view's value and its switch, with the filter and, from twelve portals, the search. The tiles, their packing and the compact rows above went with it.

### A portal's page (`#/portals/<id>`)

- **Master and detail from 1,100 px:** on the left a 264 px list of every portal under the cluster headings (the compact row, with the state word only when it needs attention; the current one framed), headed by "All portals" back to the Portals page; the list scrolls on its own and stays. Under 1,100 px the list goes and a "Portals" back link heads the page.
- **Head:** an 88 px orb, the name as the page's `h1`, the portal's description, and on the right its state word and lever. Under the head, when it applies, one band: the setup step with its one blue action for a portal that needs setup, or the failure with its cause for one that is failing (from `/v1/portals/status`). **As built:** the band says "One step left" with the step in words, or "Not responding" with the cause, and has no button: core has no route that connects a portal or tries it again, so a Connect or Try now button would have nothing to call. The band shows only while the portal is on and running.
- **An off portal:** **as built**, its page opens like any other, and each section that needs the running portal (goals, nudges, what Silas may do, slot views, and automations when it owns none) says "<name> is off: switch it on to set …" instead of its fields; the head's lever switches it on. Its cluster and compact choice can still be set, but the belt switch waits until it runs.
- **A sticky section list** ("On this page": Goals, Nudges, Automations, Silas may, Slot views, Desktop) scrolls the page to each section; the page is one scroll. Sections sit in two columns when the page is 694 px or wider, one otherwise.
- **The sections, in order,** each a framed panel, each reading its list from core and filtering it by the portal (no new route):
  1. **Goals and times:** the master's wants (`/v1/masters`, `wants`): text, number and time fields, saved on blur as `MastersCard` does; switches among them stay switches.
  2. **Nudges:** the portal's nudges (`/v1/nudges`, `portal`), each its switch, its time line, its last-14 line, and under it the lock switch with its room and the voice step, as `NudgeRow` today; the master's own check-ins (`/v1/masters`, `nudges`) here too.
  3. **Automations:** the automations the portal owns (`/v1/automations`, `owner`), each with its summary, switch and last run as `AutomationRow`, and a link "All automations".
  4. **What Silas may do:** each action with Auto, Ask or Never (`/v1/masters`, `may`), and the memory switch ("Remember things about <name>").
  5. **Slot views:** the glance views the portal offers (`/v1/portals/<id>/glance`) and which slot shows each (`/v1/layout`).
  6. **On the desktop:** the widget's cluster, its compact setting (Default, On, Off), and whether it is on the belt (all `/v1/layout`); a portal with no widget says it works in the background.
- One slow or failing list must not blank the page: each section shows its own loading and error line.
- The description, the "dev only" mark and the "experimental" note from `PortalsCard` and `MastersCard` sit in the head (as built: the experimental note from `/v1/plugins/switches`, the same manifest field `MastersCard` showed).
- **As built:** the check-ins in Nudges are the master's nudges that are not among `/v1/nudges`' rows, each a lever; they show once `/v1/nudges` has loaded.

### Desktop

**As built** (`apps/ui/src/hub/DesktopPage.tsx`, `DesktopTable.tsx`; ADR-0039 and ADR-0040, designed in [`desktop-console.md`](desktop-console.md) section 14): the page is "On the desktop": one table of every portal in the portal order, each row with one control, Off, Glance or Full, a second control with the views' names while Glance is chosen and the portal offers more than one, and up and down; every change saves at once, and a refused one puts the control back with one red line. Under the table one card, **Screen**, with the monitor the console stands on. The Mode, Gate, Belt, Slots, Dock and Widget windows panels this section first listed went with the widget windows, the styles and the slot count.

### Silas, Automations, Usage, Settings, System

- **Silas** takes the Assistant page's cards under the same names (Name, tone and voice; Your rules with Always follows; Limits and model with its escalation fields; Telegram; Alerts; Days; Exact prompt; Try it) and a panel **Nudges, for every portal** (the nudge settings and Release every lock). Its save bar stays at the foot, with Save as the page's blue button. The masters' and the nudges' per-portal parts move to each portal's page. **As built:** "Nudges, for every portal" is a card like the rest, its lock line links to the lights portal's page, and the page also has **A portal gone quiet** (`QuietCheckCard`, #513, `PATCH /v1/coach/quiet`), which came after the design. **As built (2026-11-27, the owner finds the page too busy):** the cards no longer all show at once. The page opens on a band of four tiles in a group "Silas at a glance" (two rows of two where the page is narrow), each a button with one figure: **Voice** (the name large, the tone as a chip, the voice line cut with an ellipsis), **Rules** (how many are on, a pip a rule lit when on, how many are off), **Days** (the last 14 days as small bars, each as tall as the portals that had a line, today outlined) and **Prompt** (the tools loaded, and those found by search or left out). Under it **Try it** is always in reach: one row with the message, the model, Ask and a quiet Forget the chat, and one muted line, "Real AI calls, counted against your caps." Under that a quiet row of buttons opens the cards that have no tile (Limits and model; Telegram; Nudges, for every portal; A portal gone quiet). Below, one section shows at a time: a tile or button opens its card, another swaps it, the same one closes it, and none is open when the page opens; the pressed one is `aria-expanded` with the rail's current look, and the focus moves into the card. Each card keeps its name and every field, switch and read it had: the rules are one compact row each (the switch, the words, where the rule came from, × for one that can go), the owner's own first, then the built-in ones, with Always follows folded at the foot; Days is the 14-day strip, larger, as a picker that shows the picked day's lines only (today first); the voice card's help is one line, with the rest under "More about names". **Since #1440** the page says each thing once: Nudges for every portal, A portal gone quiet and the Weekly brief moved to the Alerts page under "From Silas" (each change saves at once there), the About me switch moved to Memory, and the limits card prints the home's own per-caller cap from `/v1/ai/caps`. The page keeps the voice, the rules, Days, the prompt, Try it, Limits and model, and Telegram.
- **Automations** is today's page grouped by cluster, with the inbox at its top as **Waiting for your yes** (today's `InboxCard`, its three columns and its words from section 4). As built: a proposal whose kind names its own buttons (#513) shows those instead of Approve, Edit and Decline.
- **Usage**: spend (today's AI caps meters), by caller, and the caps form with Save caps as the blue button.
- **Settings**: Hotkeys and the owner profile; the Connections placeholder stays until its plugins move over. **As built:** the placeholder went once every portal had its own page (#820); the key rule is said once over the hotkey fields, and Save is the page's one blue button.
- **System**: the read-only Plugins list (with its experimental notes) and Scheduled jobs from today's Widgets page, and Findings from Settings. **As built:** a job shows its next run without seconds; each card keeps its own column (#821). A job's row leads with its description, its id muted after it, and says "last ran 10:42" or "failed 10:42"; the "Loaded" card went, since `cli doctor` lists what loaded (#1441).

### Shared parts and rules

- **Socketed orb:** the portal's glyph in a brass socket, its ring in the state's tone; unlit when off. Orb art and brass come from the art tokens, not copied values.
- **Lever:** today's `Toggle` restyled (a violet track, a brass knob), still `role="switch"` with its accessible name, and its word ("On" or "Off") beside it, so colour is never the only signal. **As built:** a new `Lever` in `@silas/ui` with that look, used on the Portals page and a portal's page; the card pages keep `Toggle`, since their cards were moved unchanged in function. **Since #738** `Lever` is gone: every page, the Portals page and a portal's page too, uses `Toggle`.
- **Framed panel:** an iron panel with a brass frame and its title in engraved capitals; `aria-labelledby` its title, so the e2e's `region` names hold. **As built:** `Panel` in `PortalParts.tsx`, on a portal's page only; the other pages keep their `@silas/ui` `Card`s (#613 moved them whole).
- **Name plates:** where a plate is drawn (a tile), it is the gate's plate from #595 (`apps/ui/src/scene/Plate.tsx`), not a second design. **As built:** the tile's plate is drawn in `PortalsPage.module.css` after the gate's plate (`scene/Plate.module.css`), not by the scene's `NamePlate`: the tile's plate holds a link, a state word and a lever, which the scene's plate does not. **Since #702 and #738** there are no plates: the Portals page is a table, and the scene's `Plate` went with the gate.
- **Blue glass** only for the one primary action of a view (Save, Connect, Save caps); approvals keep plain brass buttons. As built there is no Connect (see the setup band above).
- **Keyboard:** the rail first, then the page's head (filter, search), then the shelves in reading order, each tile's name link before its lever; on a portal's page the list, then the head, the section list, the sections. Every control shows the family's focus ring.

### Deep links and the e2e

`#/usage`, `#/automations` and `#/settings` keep working. `#/widgets` lands on Portals and `#/assistant` on Silas (redirects that keep `?scene=1`); `#/portals/<id>` opens a portal's page, and an unknown id lands on Portals. The scene still opens the hub on its first page. **As built:** `hubRoute` and `portalHref` (`hub/route.ts`) read and write these; any other unknown hash lands on Portals. The scene's collection shows an off portal unlit and last, and its "Switch on in the hub" opens the hub at `#/portals/<id>` (#617; the shell's `hub_page_ok` takes a page word or `portals/<id>`). Outside the shell (dev and the e2e), `scene/main.tsx` encodes the slash, so there it lands on Portals instead; a small fix is filed with the lead. **Since #738** the scene has no collection. In `apps/ui/e2e/smoke.spec.ts` the nav's label stays "Hub pages" and the links Usage, Automations and Settings keep their names; "Widgets" becomes "Portals" (or "Desktop" where the test is about the desktop) and "Assistant" becomes "Silas". Tests that open `/hub.html` and expect a card of today's Widgets page there (Glance slots, Plugins, Scheduled jobs, Dock) go to `#/desktop` or `#/system` instead.

### Where every function of today's hub goes

| Today                                                                     | Page today  | In the new menu                                                                  |
| ------------------------------------------------------------------------- | ----------- | -------------------------------------------------------------------------------- |
| `PortalsCard` (switch, description, dev only, experimental, restart line) | Widgets     | Portals: the tile's lever and state word; a portal's page: its head              |
| `DesktopCard`: mode                                                       | Widgets     | Desktop, "Mode"                                                                  |
| `GateForm`                                                                | Widgets     | Desktop, "Gate"                                                                  |
| `DesktopCard`: the belt (`BeltEditor`, #596, with its limit)              | Widgets     | Desktop, "Belt" (#596's editor); a portal's page, "On the desktop": on the belt  |
| `GlanceSlotsCard`                                                         | Widgets     | Desktop, "Slots"; a portal's page, "Slot views"                                  |
| `ClustersCard`                                                            | Widgets     | A portal's page, "On the desktop": cluster                                       |
| `CompactCard`: the default                                                | Widgets     | Desktop, "Widget windows"                                                        |
| `CompactCard`: per widget                                                 | Widgets     | A portal's page, "On the desktop": compact                                       |
| `DockCard`                                                                | Widgets     | Desktop, "Dock"                                                                  |
| Plugins, Scheduled jobs                                                   | Widgets     | System                                                                           |
| `InboxCard`                                                               | Assistant   | Automations, "Waiting for your yes"                                              |
| `NameCard`, `RulesCard` (with Always follows), `LimitsCard`               | Assistant   | Silas, same names                                                                |
| `TelegramCard`, `AlertsCard`, `DaysCard`, `PromptCard`, `TryCard`         | Assistant   | Silas, same names; the save bar stays                                            |
| `MastersCard`: wants                                                      | Assistant   | A portal's page, "Goals and times"                                               |
| `MastersCard`: may, memory                                                | Assistant   | A portal's page, "What Silas may do"                                             |
| `MastersCard`: check-ins, state and setup step                            | Assistant   | A portal's page: "Nudges"; the head and its setup band                           |
| `NudgesCard`: rows (switch, lock, room, voice, last 14)                   | Assistant   | A portal's page, "Nudges"                                                        |
| `NudgesCard`: settings, Release every lock                                | Assistant   | Alerts, "Nudges, for every portal" (Silas until #1440)                           |
| `AutomationRow` with its details (params, dry run, nudges, history)       | Automations | Automations, by cluster; a portal's page, "Automations" (the row, linking there) |
| AI caps, Today by caller, `CapsForm`                                      | Usage       | Usage                                                                            |
| `ProfileForm`, `HotkeysCard`, Connections                                 | Settings    | Settings                                                                         |
| `FindingsCard`                                                            | Settings    | System                                                                           |
| `WaitingCount`                                                            | the nav     | The stud on the Automations link                                                 |
| Build line, Leave, `TelegramNotice`                                       | the header  | The rail's foot; the notice above the page                                       |
| Design (the gallery, dev only)                                            | the nav     | The rail's last link, dev only                                                   |

### Left for later

- A tile's live third line (what the portal says now, one glance request per portal): the ledger's idea, not taken; a later step if the owner misses it.
- The drawn finish of Automations, Usage, Settings and System beyond their cards. (The belt's editor, #596, has landed.)

### Where it lands

D2, the rail and the seven pages (the shell, the redirects, today's cards moved unchanged in function); D3, the Portals page as shelves of tiles and compact rows, with search, the filter and the lever; D4, a portal's own page; D5, the scene's collection showing an off portal with the way to its page. Each is its own issue under O18, built in that order. As built: D2 is #613 (PR #621), D3 #614 (PR #625), D4 #616 (PRs #628, #630), D5 #617 (PR #618).

## 8. Red Light's bulbs and rules (#640)

From the owner's finding of 2026-11-17 (note 1) and ADR-0037 decisions 1, 3 and 5: a Red Light rule is for one bulb, at most one rule per bulb, and the body shows every bulb with its rule so the owner can tell at a glance which bulb has which rule, its time, and whether it is red now. Today's body (`plugins/red-light/ui/rules.tsx`) lists the lock rules by goal with a room, and tells the owner to make a zone of one light; #644 replaces it with what this section fixes.

The pick is **the switchboard**: a ledger grouped by goal, the goal's time written once on its head line, its bulbs on a thin rail under it; free bulbs as chips by room; what cannot take a rule behind one quiet line. The direction was drawn as a dev-only mock-up in `apps/ui` (`red-light-shelf`), which #793 removes now that the body is built (#644, #701). It was **the direction for layout and content, not a pixel target**; its house was invented ("Example Lamp", "Example Goal", a room called "Workshop"). The other direction, a ring of bulbs, stays on the branch `design/red-light-bulbs-ring`: it showed lamps without names and still needed a list in its middle to say which bulb has which rule. Captures, kept with the run's files rather than the repo: `bulbs-shelf-<place>-<count>-<state>.png` for the ring (`22-mixed`, `22-red`, `22-picking`, `22-waiting`, `8-empty`, `40-mixed`), the page (`22-mixed`, `22-mixed-960`, `22-red`, `22-waiting`, `40-mixed`) and the widget (`22-mixed`, `22-red`, `22-waiting`).

### The list

- **Every bulb** the lights portal knows (`hue.lights`, the new read of ADR-0037 decision 8, built by #642), each in exactly one place: ruled, free, or unable to show red.
- **Rules, grouped by goal.** A head line per goal: its name, how many bulbs, "by 10:00" once with "today" or "tomorrow" (the next deadline), and Change time (on the head, not on each bulb's row as #640 first said: the time is the goal's, so it is changed once there). Under it, on a thin rail, its bulbs: mark, name, room, state word. A goal with a red bulb sorts first, then by the next deadline. The time is the goal's, so bulbs that share a goal share it; Change time says how many bulbs move with it before Save.
- **States, always a mark and a word:** armed (warm outline bulb, "Armed"), red now (filled red bulb with the view's one glow, the row tinted, "Red now · 25 min"), switched off (dim hollow bulb, muted name, "Switched off"), unreachable (dashed bulb, amber "Unreachable"), won't turn red (dashed bulb, amber "Won't turn red", while the lock action isn't Auto, with one line above the rules saying where to make it Auto). Colour is never the only signal.
- **Delete** on a bulb's row shows on hover and focus, and always where there is no hover; it asks once more in place ("Keep it" takes focus). When the bulb is red now, the ask says the goal's other bulbs go back for today too.
- **Back after** (#674, ADR-0037 decision 9): under a ruled bulb's line, its come-back time in muted words ("back after 5 min", "back at once", "stays off") and one quiet control "Back after" that opens in place a row of choices (At once, 5 min, 15 min, 30 min, Never) with the current one marked; a click saves it through core's `nudges.setBack` and closes the row. While a lock holds the bulb, the open row adds the muted note "Applies from the next time it turns red." On the page and in the plain widget it is the row's second line; in the gate's 32 px rows it shows only on hover and focus, with Delete.
- **The old room rule** (a lock nudge with a room and its lock on) is one quiet row under Rules: "Old room rule · <room> · <goal> by <time>" with its Delete. The body no longer makes room rules.
- **Free bulbs:** chips by room (a room's name, then its bulbs' names; bulbs with no room last, under "No room"). A filter "Find a bulb or room" appears past 16 bulbs.
- **Can't show red:** one quiet line "<n> bulbs can't show red" that opens the list; each with "whites only" or "brightness only", and no box. They cannot be picked.

### The pick and the typed line

- Picking a free colour bulb opens the box under its room: "Rule for <bulb>", the line, Draft and Cancel. No goal buttons (the owner, 2026-11-18: they read as examples nobody asked for); a line that names no goal or time is answered with the goals a rule can use. The bulb is fixed by the pick; the line gives only the goal and the time.
- **Set rule** (#669, the owner after his first real rule, 2026-11-18): after Draft the box shows what it understood as one line ("Example Goal by 10:00, or Example Lamp turns red"), then **Set rule** as the one blue button, Change (back to the typed line) and Cancel. When the goal already drives other bulbs at another time, one muted line says "This moves N other bulbs to HH:MM too." Set rule calls core's `nudges.setLight` from the click only (core checks every value again), is off while the call is out, then the box closes and the bulb shows under its goal. A refusal shows core's plain line in the box, which stays understood. No waiting state: the body reads core's list every 30 seconds, so a rule set elsewhere shows soon.
- **A failed draft** shows its plain line under the box (`role="alert"`, for example "That bulb can't show red." or "That isn't a goal with a lock."); the line stays as typed so it can be changed.

### The other states

- **No bridge, or the lights app can't list its bulbs:** one plain line in place of the bulbs ("The lights app can't list its bulbs yet"); the score and the rules still show.
- **No bulbs:** "No bulbs yet" in place of the free list.
- **No goal with a lock nudge:** the box says no goal ships a lock yet, and Draft is off.

### The sizes it must fit

- **In the gate's disc (544 by 544 at the 22-bulb house):** the body owns the whole disc in three parts, only the middle scrolling. Top cap: the header (pop-out, title, close), then the score as one strip of three numbers and the week's dots, or the red card while a light is red; a control swaps it to the six panels. Middle: the ledger, 436 px of content, its ends faded; a short ledger centres. Bottom cap: "<n> free bulbs" (jumps there, only when the ledger overflows), "<n> bulbs can't show red", and the next deadline. Text 12 px, names 13 px, rows 32 px; columns 18 / 1fr / 72 / 108 / 80. This is a new ring mode where a body takes the whole disc instead of the 0.7 box, which the body opts into through a flag next to the widget frame's page context (`useWidgetPage()` in `WidgetFrame`); every other body keeps today's box (regular bodies stay at most `RING_BODY_WIDTH`, 342 px, and a focused one within `FOCUS_SIZE`, 720 by 644, in `apps/ui/src/widget/focus.ts`).
- **On the page (1440 by 960 and down to 960 wide):** the score as one strip of six panels and the week on top; Rules on the left (46%), Free bulbs on the right in room columns of 196 px or more (three at 1440, two at 960). Text 13 px, names 14 px, rows 36 px.
- **In the plain widget (340 wide):** one column: the score strip, Rules with two-line rows, then Free bulbs (a room heading over its chips).

### Keyboard

Pop-out, close, the score control; per goal Change time, then each bulb's Delete; the old rule's Delete; the filter; the chips room by room; the box (the line, Draft, then Set rule and Change, Cancel) right after its room; the bottom cap's buttons. Targets are 32 px or more (chips drawn 28, hit 34).

### Where it lands

#644 builds the body to this section (the ring, the page and the plain widget) and the draft for a picked bulb (`red-light.draftRule { text, goals, light }`, where `light` is new).

### In the console

#701 orders the body for the console's pane (`docs/design/desktop-console.md`, the Red Light pane of `docs/design/console-concept.html`), the same body from a 340 px widget to the 656 px pane: the alarm first (what is red, since when, the time since counting every second, and "Ends when … is done"; with nothing red, the next deadline counting down), its rule as three chips, the rules as a table (one row a bulb's rule, with every control above), every colour bulb by room as a lamp (red, a violet edge with a rule, plain and pickable when free), the last 14 days, and the score folded under one line when narrow. Nothing in it ends a lock.

The owner's finding of 2026-11-27 (the tile's "dodged · red min" said nothing: no period, a four-digit minute count, and no sign of lights turned off) replaced the week-shaped score with three outcomes over a rolling 7 days (today and the six days before): **dodged** (done before its time, no light went red), **late** (done after the light went red, with how long it was red) and **failed** (never done: Not today, its rule switched off, run out, or an end that was lost). The tile and the compact line read "2 dodged · 1 late · 1 failed" with the muted "last 7 days" (or "Nothing came due"). In the body the outcomes come right under the alarm and its chips, on screen in the 656 by 760 pane without scrolling: the three numbers in one row at every width (late amber and failed red above zero, a zero muted, dodged plain), how long the late lights were red, the 7 days before, the runs that came due with no light held, the 14 days' strip by each day's worst outcome with the period's 7 set apart, and the recent runs, one row each with the day, the goal, the outcome and its time red. Then the rules and the bulbs, then all time folded behind one button. A time red is written one way everywhere: "40 s", "12 min", "1 h 05 min", "1 d 2 h".

## 9. The GitHub portal's board (O38)

The owner's picks of 2026-11-26. The GitHub body gets a second view, **Board**, beside the pull requests. It has a tab for every repo that has a board on one of the owner's GitHub Projects. Each tab is a board as on GitHub Projects: a column per lane, a card per milestone, and a card's issues in a panel that slides in over the board's right side (the owner's three sketches, #1305). Colour says a card's and an issue's state at a glance, and an issue's title opens it on GitHub (#1307, the owner's "ill take your design choices"). The names below are examples; code and tests use made-up repos.

```
 GITHUB          Pulls  [Board]        Updated 16:09 · 4,812 left    ↻  ▣  ×
 1 Example App •   2 Example Tools   3 Example Site
 ━━━━━━━━━━━━━
 ■ EVERYDAY             7   ■ ADVANCED             8    5   9
 ┌──────────────────────┐   ┌──────────────────────┐    L   D
 │ Findings             │   │ O29                • │    A   O
 │ 4 open, no milestone │   │ A conversation       │    T   N
 └──────────────────────┘   │ portal               │    E   E
 ┌──────────────────────┐   │                 7/11 │    R
 │ O22                  │   │ ▰▰▰▰▰▰▰▰▰▰▰▰▱▱▱▱▱▱▱▱ │
 │ The desktop as a     │   └──────────────────────┘
 │ console              │   ┌──────────────────────┐
 │                70/75 │   │ O36       Due 18 Nov │
 │ ▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▱ │   │ Deals beats a web    │
 └──────────────────────┘   │                25/27 │
                            │ ▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▱ │
                            └──────────────────────┘
 ↑↓←→ pick · ⇧ arrows move · drag · Enter issues · Esc close · 1–9 repo · o GitHub
```

### The board: a column per lane

- **Columns:** the lanes come from the Project's Lane field options, in their order, one column each, side by side. A column's heading is a small square in the lane's own colour, the lane's name and its milestones' count. Cards with no lane make a last column, "No lane". A lane that starts folded (Later and Done) is a thin column with its count and its name on end, and a press opens it; a press on an open column's heading folds it again. Done is read-only, because a milestone gets there by closing.
- **Cards:** one per milestone, in the Project's order, which is the build order. A card shows the code in its lane's colour, the name on up to two lines (whole on hover), and a bar with closed of all; an amber dot when something on it waits on the owner, and its due date in red while it is past due.
- **A card's state** is one colour, on its bar and a 3 px left edge: every issue closed, good (and the count, "12/12", too); some closed, info; none closed, neutral; past its due date, bad. Complete wins over a passed date, and past due wins over started and untouched. The panel's bar says the same.
- **A lane's colour** only tells the columns apart: the chart series tokens by the lane's place among the lanes that aren't Done, the good tone for a lane marked done. State keeps the tone tokens. The findings card (open bugs with no milestone) stays first in its lane: nothing is placed above it.
- **Sizes:** in the console's pane each column keeps 220 px, and the board scrolls sideways inside itself, stopping at a column's edge. In the grown console the columns share the width, at least 200 px and at most 340 px each, so four lanes show side by side in a 951 px pane with no sideways scroll.
- **Picking:** ↑ ↓ (or j k) pick a card in its column. ← → change column, to the same row or the column's last card. Home and End go to a column's ends. 1–9 switch repos. `o` opens the picked milestone or issue on GitHub.
- **Moving:** Shift+↑ ↓ moves the picked card in the build order; at the top or bottom of a lane it moves into the lane before or after. Shift+← → moves it into the lane beside it, at the same row. A card can be dragged within its column or onto another one: a violet line shows where it will land, and it lands there, the lane and the place in one move. A drop on a column's heading, or on the room under its cards, puts the card at that lane's end. Each move saves at once. A failure puts the card back and shows one red line. Nothing moves a card but the owner's drag, key or press.

### The panel: a card's issues

- **Opening and closing:** a press on a card, or Enter, slides a panel in over the board's right side in 160 ms, the board area's full height. It is about 420 px wide, and never so wide that it hides the first column; it sits on the menu surface, with a border and a soft shadow, and what it holds stays in sight while the body scrolls. The board is dimmed under it but stays a drop target. With reduced motion the panel is there at once, with no slide. Enter puts the keys on the issues and ← takes them back to the board; while it is open the panel follows the pick. Escape, the × control, a click on the board outside a card, or a second press on the card closes it.
- **Header:** the code as a chip in the lane's colour, the Summarize button, GitHub ↗ and the × control; the milestone's name; its lane and place ("Advanced · 5 of 9") over a progress bar in the card's state colour (never `levelTone`, so a new milestone at 2/40 does not read as failing) with "4/9 · 5 open".
- **Issues:** the open issues in the card's order, one row each on a hairline, with a surface under the pointer: a state mark (open, an info ring; waiting on the owner, a warn dot), the number in the number face, the title, a small "bug" chip in the bad tone for an issue labelled `bug`, and the age at the right, in warn past 30 days. Closed issues are folded under "Closed n", each with a good tick and its title muted. A card's issues are read from GitHub only while its panel is open.
- **Titles:** an issue's title is a link: a click opens the issue on GitHub in the browser, as GitHub ↗ does, with ↗ shown while it is pointed at or has the keyboard. It neither picks its row nor drags it; the rest of the row picks it, and drags it.
- **Summaries** (#1308): under each open issue's title, its kept summary, one or two plain sentences written by AI, on up to three lines in the muted colour. One written before its issue's last change (the issue's `updatedAt` is later than the one it was written at) is followed by "written before its last change". A summary is plain text: never markup, a link or a hover title. Closed issues get none.
- **Summarize with AI:** one button in the panel's head, beside GitHub ↗, for the whole milestone: none on an issue's row, and none while the milestone has no open issue. It reads "Summarize with AI" while none of the listed open issues has a summary, "Summarize 3 new" (the count of the missing and stale ones) when some have one, "Summarized" and off when every one is fresh, and "Summarizing…" and off while the call runs. AI runs only on this press: opening the panel, a refresh, a pick or a key never asks it, and the panel only reads the kept ones, again after every press. When a press fails, the caps' refusal among them, one red line in the panel says what core's AI service said, until the next press; the rows show what is kept.
- **Moving issues:** the picked row carries its tools (↑ ↓ and "Move to…", and "Delete issue" at the line's right end) on a line of its own under its title. An issue moves within the milestone with Shift+↑ ↓, the ↑ ↓ buttons or a drag, and to another milestone with "Move to O__" (a picker of the repo's open milestones) or by dragging it out of the panel onto that milestone's card. A moved issue lands under its new milestone's card within a minute, through the repo's own milestone-cards workflow.

### Deleting an issue or a milestone (#1309)

The owner's words: the button "will go from [delete milestone] or issue and then it expands to 'Are you sure? Yes/No button'". Both deletes are the owner's press in the panel alone (ADR-0072).

- **Where they sit:** "Delete issue" at the right end of the picked row's tool line; no other row has one. "Delete milestone" at the panel's foot, left, under a hairline, apart from every other control; the findings card and a card in Done have none.
- **The confirm, in place:** idle, a quiet text button, muted, in the bad tone under the pointer and the keyboard. A press turns the same spot into the question with "Yes" (the bad tone) and "No". "No" is that same button, kept at least as wide and at the same end of its line, so the second press of a double click lands on "No", never on "Yes"; the keyboard starts on it. "No", Escape (which closes only the question, not the panel), a press anywhere else, or six seconds put the button back with nothing sent. Only a press of "Yes" sends, once, and it is off while any move or delete is out. No key is bound to either: not Delete, not Backspace, and Enter on a row or a card never reaches one.
- **Delete issue's question:** "Are you sure?". Yes closes the issue on GitHub as not planned and clears its milestone; it can be reopened there. The row leaves the open list at once, as a move shows; a refusal puts it back with GitHub's reason in the panel's red line.
- **Delete milestone's question** says what goes, with the real count of open issues: "Are you sure? This closes its 5 open issues and removes the milestone from GitHub for good." ("its 1 open issue" for one; "This removes the milestone from GitHub for good." with none). Yes closes the panel and the card leaves the board at once. When GitHub stops it part way, or refuses, the card comes back with its panel open, the reason in its red line, and the board read again so it shows what GitHub has; the button stays for the press that finishes it.
- **The panel's one red line** says a refused delete's reason, else a failed Summarize's words.

### Colour, set-up and the rail row

- **Colour carries state,** and the lanes' own colours only tell the columns apart:
  - a card's state on its bar and edge: good complete, info started, neutral untouched, bad past due;
  - amber for an issue or milestone waiting on the owner (the `•` mark), and an open issue's age past 30 days;
  - red for a read or a move that failed, a milestone past its due date, and a bug;
  - violet for the pick and for where a drop will land;
  - no gold on the board, since every move saves at once and there is no single main action.
- **Set-up:** shown in the body as steps with one button each, the way every portal does it:
  - "Make a classic token" opens GitHub's new-token page with the `project` and `repo` scopes ticked;
  - "Store it" (`cli secrets set github.token`);
  - "Check again" (blue).
  - A token that can't read a board says which scope is missing, in amber.
- **The rail row:** the GitHub row in the console's rail shows a **Board** key and the pull-request line. The Board key opens the body on Board, at the repo looked at last. The runners never reach the row, its line or its tone: a runner offline (parked on purpose, 2026-11-27) turns nothing red. Nor does a draft pull request's failing checks: the line's failing count leaves drafts out.

### Where it lands

The O38 issues build this section: the reads, the body, the moves, drag, the rail row's key, and Silas behind Run. #1305 turns the first build's list of milestones and its side pane into the board of columns and the panel; #1307 colours the board by state and redraws the panel with linked titles; #1308 writes a summary under each open issue's title on the owner's press; #1309 adds Delete issue and Delete milestone behind their in-place Are you sure?.

## 10. Presence: home or away, and the Apple devices (O46)

From [ADR-0087](../adr/0087-presence-home-or-away.md) and the owner's redo of 2026-12-03: the body reads like the Find My app's list. It says Home or Away, lists the owner's Apple devices with a Sound button each, and holds one row for the Apple sign-in. Nothing is typed that the app can find itself. It offers no automation, nudge, reminder or alert: the owner makes a rule on leaving by asking Silas, or in Lights. The mockup is exact for what is on the screen and its order, loose for spacing. The names are examples: code and tests use Device A, Device B and Device C.

```
+- Presence --------------------------+
|   HOME              since 6:12 pm   |
|   Away after 30 min off Wi-Fi       |
|   Phone seen 2 min ago      [Pause] |
|                                     |
|   Devices                 [Refresh] |
|   Phone     82%   here     [Sound]  |
|   Watch     64%   here     [Sound]  |
|   Earbuds    -    2 h ago  [Sound]  |
|                                     |
|   Apple   signed in     [Sign out]  |
|                                     |
|   What is kept                    > |
+-------------------------------------+
```

One column, in the pane and in the grown console alike (the body asks for 656 by 760): Now, Devices, Apple, What is kept. The body reads `presence.status` on open and on `presence.updated`, and the device list on open and on Refresh. Nothing in it runs on a timer except the search's own steps while a search is on.

### Now

- **Home or Away** is the largest text in the body, in capitals, with "since 6:12 pm" at the right in the number face. A time is the clock alone today, with the weekday this week and the date before that.
- **"Away after 30 min off Wi-Fi."** The number is a control: a press turns it into a number field (1 to 180) that saves on Enter or on leaving the field (`presence.setSettings { awayAfterMinutes }`), and Escape puts the old number back. This is the wait an "after N minutes away" rule uses.
- **"Phone seen 2 min ago"** is the named device's short name and its last sighting: "not seen yet" before the first. With more than one named device, the newest sighting.
- **Pause** is the switch at the row's end. Switching it on is one press; nothing is looked for, kept or sent while it is on.
- **Before the first sighting** of a kept device, the big word is "LOOKING" and the line under it says the first check runs within a minute.

### Not set up

In place of Now's lines, while no device is named:

- **One button, "Find my phone"** (the body's one primary button), over one muted line: Presence looks at the home Wi-Fi to see which device is the phone, and keeps no other device.
- **Searching** shows one line per step of `presence.searchStatus`, read once a second while a search is on, the current step in the body's normal text and the finished ones muted:
  - "Turn Wi-Fi off on your phone." (`turn-wifi-off`);
  - "Now turn it back on." (`turn-wifi-on`);
  - "Found it." with a name field already filled ("Phone") and **Keep** (`found`). Keep sends `presence.searchKeep` and the body becomes Now.
- **A search that can't finish** says what to do in one plain line, with **Try again**:
  - `rotating`: "Your phone uses a new Wi-Fi address each time it joins. In the phone's Wi-Fi settings for this network, set Private Wi-Fi Address to Fixed, then try again."
  - `unclear`: "More than one device left the Wi-Fi just then. Try again, and switch off only the phone's Wi-Fi."
  - `none`: "No other device answers on this PC's network. Put the phone on the same Wi-Fi as this PC, then try again."
  - `expired`: "That took longer than three minutes. Try again."
- The Devices and Apple cards are below it as in every other state: the Apple sign-in does not wait on the search.

### Devices

- **One row per Apple device**, on a hairline, in Apple's order: its name (outside text, shown as text only), its battery as a percentage or "-" when Apple gives none, then "here" or how long ago it was located ("2 h ago"; "not located" when Apple has no location), then **Sound**.
- **Sound** calls `presence.playSound` for that row. While it runs the button reads "Sounding…" and every Sound button is off. A device that can't play one has no button.
- **Map** follows Sound on a row that is located and not here: a link that opens Apple's map site at that spot in the owner's browser. Nothing is sent before the press.
- **"here" waits on a home point.** Presence has none today (ADR-0087 decision 4), so every located row shows how long ago it was located, with Map.
- **Refresh** at the card's head reads the list again. The list is read when the body opens and on Refresh, never on a timer; a second read inside a minute shows the same answer.
- **Signed out:** no rows and no Refresh. One muted line: "Sign in to Apple below to list your devices."
- **Apple did not answer:** the rows read last stay, and one plain line stands under the head: "Apple didn't answer. Refresh tries again." With no rows read yet, the line stands alone.

### Apple

One row.

- **Signed out:** "Not signed in" with **Sign in**, which opens the form in the row's place: the Apple ID and the password (a password field, autocomplete off), then the six-digit code with where Apple sent it ("to your devices", "by text"). The code step sends the code alone. The Apple ID, the password and the code live only in the form's own state for the two steps; nothing typed is kept once signed in or cancelled. A step can take a couple of minutes on a bad day: it says so, and its buttons stay off until Apple answers.
- **Signed in:** "Signed in since 28 Nov" with **Sign out**, which asks once in the row's place.
- **Apple wants a new sign-in:** "Apple ended the sign-in on 14 Jan." with **Sign in**. Home or Away does not depend on it and carries on.
- **With no helper in the build** (a dev run), the row is one line saying so, and there is no form.

### What is kept

A closed fold at the bottom. Open, it shows the counts and their oldest and newest times (sightings, arrivals and departures), the newest arrivals and departures, the named device with **Remove** (which asks once, and puts the body back to "Find my phone"), and **Delete everything** behind its confirmation.

### The states, by name

- **Not set up:** the "Find my phone" button; the tile and the rail row say "Find my phone".
- **Searching:** the steps above.
- **Home** and **Away:** the Now card, the word in the good tone at home and neutral away.
- **Paused:** the big word is "PAUSED" with the pause switch on, and one muted line: nothing is looked for until it is switched back on. The device rows read before the pause stay; Refresh, Sound, Map and Sign in are shown without their action. Sign out stays.
- **Apple signed out**, **Apple wants a new sign-in** and **Apple did not answer:** as the Devices and Apple cards say above.

### Rules for the whole body

- **A failure is one plain line in the row it belongs to,** in the body's normal text: no box, no warning colour, no icon. It is still announced to a screen reader (a polite live region).
- **Colour carries state only:** the good tone on HOME, and the one primary button of the state (Find my phone, Keep, or the form's Sign in). Nothing is amber or red.
- **No Places card, Items card, "Add items" fold, minutes control for Apple or device pick,** in any state.
- **The compact tile and the rail row** say Home or Away and since when; paused, "Paused"; not set up, "Find my phone".

### Where it lands

#1405 builds the search and the sweep, #1406 the device list, Play sound and the one sign-in, #1408 this body, #1409 takes places and tags out, and #1410 proves a rule on leaving with the lights.
