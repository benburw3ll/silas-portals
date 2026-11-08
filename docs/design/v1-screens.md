# The v1 screens

What the desktop widgets, the Automations page and the Proposals inbox look like in v1, decided so that the issues that build them (#294, #295, #159, #148, #293, #290) need no guessing. The owner approved three mockups on 2026-11-07 (kept with the owner's files; they carry sample data, so they stay out of the repo), and this page turns them into decisions on the design system the repo has. Where it departs from a mockup, it says so and why.

Everything here is built on `packages/ui` as it is: the `glass` family, its tokens and its components. The purple lab backdrop, the circuit lines and the "Lab console" title in the mockups are theme work, which is O8 (#89); v1 keeps the glass surfaces and takes the lab only in words.

## 1. The look, in one place

- **One family.** The hub and every widget use `glass` (`data-wb-family="glass"`): translucent dark surfaces, white text in four strengths, gold (`control.primary`, `#ffd27a`) for the one primary action in a view. No new tokens or families in v1.
- **Tones mean the same everywhere.** `good` (green): on, success, approved. `warn` (orange): unavailable, needs setup, expiring soon. `bad` (red): failed, not responding. `info` (blue): live, running. `neutral`: skipped, declined, off. A coloured dot or chip carries the tone; the word next to it carries the meaning, so colour is never the only signal.
- **Numbers in the number font** (`font.number`): weights, kilocalories, percentages, counts, times. Words in `font.ui`.
- **One primary button per view** (`Button variant="primary"`): Approve, Confirm, Dry run, Live view, Reflect. Everything else is the default button.
- **Chips.** The mockups use small rounded chips for streaks ("12 days"), counts ("3 waiting"), and states ("Live", "Unavailable", "6 days left", "Draft"). `packages/ui` gets one `Chip` component (`tone`, optional glyph, text), shown in the gallery, and every chip on these screens is that component.
- **Section headings** in the hub (HOME, BODY, MIND & TOOLS, WAITING, HISTORY): small capitals, letter-spaced, a thin rule to the right, as a `.section` style in `Hub.module.css`. No icons in v1.
- **Words.** The owner's terms from `AGENTS.md`. Empty states take the brand's lines (`docs/brand.md`): "No contraptions running yet.", "No experiments waiting for your yes." Headings, health, money, warnings and anything the owner decides on stay plain. The assistant is shown by the name the owner chose, never a hard-coded "Silas".
- **Narrow widths.** Every multi-column layout below becomes one column under 900 px, in the order given.

## 2. Desktop widgets (#294 dock, #295 compact)

The mockup shows the nine widgets in three clusters, each with a heading: **Home** (Lights, Ring), **Body** (Meals, Weight, WHOOP, Physique, Quit That), **Mind & tools** (Gratitude, Usage). On the desktop each widget is its own window (ADR-0010), so the clusters are an order, not a frame:

- **Cluster is a layout setting per widget** (`home`, `body` or `mind`), kept in the layout store beside places and locks, with core's default table (hue and ring → home; meal, weight, whoop, physique, quit-that → body; gratitude and usage → mind; a new portal → body). The hub's Widgets page shows the three clusters with their headings and lets the owner move a widget between them. This is an addition to #294's layout setting, and the only place the cluster lives: no manifest field.
- **The dock (#294) stacks in cluster order, then by name:** Home at the top of the column, then Body, then Mind & tools. The second column, when the first overflows, continues the same order. No heading windows.
- **Full widget anatomy** stays `WidgetFrame`: the title, the status line under it (today's subtitle), on the right a streak chip where the portal has one (Meals' plan day, Gratitude's and Quit That's day counts) and the pin. The bodies in the mockup are the target for each portal: Lights as room rows with a toggle and a brightness bar each; Ring with the live still, the three latest events and Live view / Snapshot / History; Meals as a check row per meal with its kilocalories and the day's bar; Weight as four `Stat`s (current, 7-day, 30-day, since start) over a sparkline; WHOOP as three `Dial`s (recovery, strain, sleep) over the 7-day bars; Physique as the three latest photos as thumbnails, the score and the four part scores as chips; Quit That as a row per habit with its 14-day bar, today's amount and its change; Gratitude as the three prompts with their answers and the primary Reflect button; Usage as a block per account with its two bars. Each portal brings its body in step in its own PR (N6: Lights #356, Ring #357, Meals #358, Weight #359, WHOOP #360, Physique #361, Quit That #362, Gratitude #363, Usage #364); none of this blocks #295. The mockup is the direction, not a pixel target (the owner, 2026-11-07): the words, the anatomy and the tones hold, the rest is the builder's. Meals has no kilocalories in its data, so #358 counts items done of due until the plan carries them.

### The compact line (#295)

One line, 40 px tall, the full widget's width: a tone dot for the portal's state, the name, **one value** in the number font, and a short state text in muted type. It is the full card's header row, so expanding reveals the body under a line that does not move.

| Widget    | The value                                     | The state text                                    |
| --------- | --------------------------------------------- | ------------------------------------------------- |
| Lights    | rooms on, as "3 of 4"                         | the brightest room's name and level, or "All off" |
| Ring      | battery, as "82%"                             | the latest event and its time, or "Quiet"         |
| Meals     | kilocalories logged, as "1,510"               | "3 of 4 meals" and the plan day                   |
| Weight    | today's weight, as "181.6 lb" (plain: health) | the 7-day change, or "No weigh-in today"          |
| WHOOP     | recovery, as "78%"                            | strain and sleep, as "12.4 · 7h 42m"              |
| Physique  | the latest score, as "7.8"                    | "Check-in #14" and its day                        |
| Quit That | the longest streak, as "28 days"              | the first habit's amount today                    |
| Gratitude | entries today, as "1 of 3"                    | the day streak                                    |
| Usage     | the 5-hour window left, as "34%"              | "Resets 10:15 PM"                                 |

Every value comes from what the widget already fetches: no new endpoints. When a value has no data, the slot shows "--" (the `Stat` convention).

**Offline and empty:** the name stays; the value is "--"; the state text says why, with the tone on the dot: `needs-setup` → "Set up in the hub" (warn; the step itself is shown in the hub, never on the desktop, since it may name a command); `failing` → "Not responding" (bad); core unreachable → "Offline" (the `StaleBadge` word, neutral); set up but nothing stored yet → "No data yet" (neutral).

**Growth:** the mouse enters (150 ms) and the body appears under the header, the window growing away from the dock edge (#295's shell rule); the mouse leaves (600 ms) and it folds back. The header does not change between the two states, so nothing jumps. 120 ms opacity on the body; none under reduced motion.

## 3. The Automations page (#159)

- **Where:** a hub page "Automations", in the top navigation between Usage and Assistant (Widgets · Usage · Automations · Assistant · Settings; Design stays last as the gallery).
- **Header:** the page title "Automations" in the page's plain `h1`, and the lead line "What runs on its own, with no AI: a trigger, its conditions, its actions." The mockup's "New automation" button is left out: in v1 an automation is made by asking the assistant (#293) or with `cli`, never from this page (#159's boundary), so the header's right side is one muted line: "To add one, ask the assistant."
- **Groups:** three columns, **Home**, **Body** and **Mind & tools** by the widgets' clusters, each portal a subheading inside its cluster with its automations under it, then a fourth column **Yours** for the owner-made ones (`source` is `owner` or `proposal`). A cluster with no automations is left out. This keeps #159's "grouped by owner" and adds the cluster order so the page reads like the desktop.
- **A row, collapsed:** the title in bold; under it the one-line `summary` from core, in the sentence form the issue gives ("When the doorbell rings, if the sun is down: light a room for 5 minutes"), the same words Telegram shows (the mockup's arrows are not used, so the two doors never disagree); the `Toggle` on the right; a last-run line below: a tone dot, the time, the outcome word ("Success", "Skipped", "Failed") and, for a skip or a failure, its reason.
- **Unavailable:** the toggle is disabled, a warn chip "Unavailable" sits by the title, and the reason takes the last-run line in warn type ("Needs a location for sunset. Set it in Settings." with Settings as a link).
- **A row, expanded** (click anywhere on it; one open at a time; the open row has the family's focus ring as its border, which is the mockup's gold outline): **Parameters** as a label and control per param (number → `Slider` with its value box, switch → `Toggle`, time → a time field, choice → a select filled from its `from` action), saved on change with a small "Saved" in ok type; a **Dry run** button (primary, with a play glyph) whose result, #158's explanation, appears in a muted block under it; **Run history**, newest first, the last 20 rows as outcome word with its dot, time, and the reason or skip count. Owner-made rows add a text button "Delete" that asks inline once.
- **Empty:** "No contraptions running yet." and, plain, "Portals ship their automations switched off. The ones that can run appear here as the portals are set up."
- **Telegram `/automations`:** the mockup's phone pane is the reference: one line per automation, "✅ Arrive home lighting" or "⏸ Sunset ambience", each with one button that switches it the other way; at most 20, then "more in the hub". One that isn't available keeps its button and answers with the reason and a pointer to the hub, as #159 says.

## 4. The Proposals inbox (#148, #293, #290)

- **Where:** the top of the Assistant page, a full-width **Inbox** section (not a page of its own: it is one card pattern of that page, as #148 says), titled "Inbox" with a count chip ("3 waiting"). The Assistant tab shows a small gold count when anything waits.
- **Three columns:** **Waiting** on the left, the **selected proposal** expanded in the middle, **History** on the right. The mockup's "Pending" and "Review" columns are these two: every pending proposal is a compact row in Waiting, and the one the owner clicks is the expanded card. By default the oldest-expiring one is selected.
- **A waiting row:** the title, the change line under it (an automation's summary, or the rule's text), a chip with the time left ("6 days left"; warn tone under two days), and a chevron.
- **The expanded card:** the title; the expiry chip; **Why the assistant suggested it** (the proposal's `why`); **Change** (the change line, and for an automation its params as a read-only list); the buttons **Approve** (primary), **Edit**, **Decline**. Approve applies and moves it to History. Edit opens a form from the kind's schema in place (a rule: its text; an automation: the summary with its params), and saving makes a new proposal that supersedes this one. Decline moves it to History. The UI word is "Decline"; the state in the table and the API stays `rejected` (a contract).
- **Your requests:** a draft the owner asked the assistant for (#293: "here is the draft, Confirm?") and a rule change with its preview (#290) appear in Waiting too, labelled with a neutral chip "Your request", with **Confirm** (primary) and **Cancel** instead of the three buttons. They are read from the confirm module's pending rows through a small admin endpoint that #293 adds, never from the proposals table: #148's rule that an explicit request never lands in the inbox is about the table, and holds.
- **History:** the last 30 days, at most 20 rows, each a tone dot and word ("Approved" good, "Declined" neutral, "Expired" neutral, "Failed" bad with its reason), the date, and the change line.
- **Empty:** "No experiments waiting for your yes."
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
