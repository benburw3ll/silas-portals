# The To-do portal

**Built** (#951; #943, outcome O26, 2026-11-20): the design rules the build and every later change follow. The names live in `plugins/todo/contract.ts` and the area colours in `plugins/todo/ui/palette.ts`. On a name, the contract wins; on a rule, this page does.

## 1. Why

The owner works best rotating through tasks in different areas over the day, each on a short timer. Holding that rotation in their head got chaotic, so the portal holds it and shows one task at a time. Each rule answers an ADHD need:

| Need                  | The answer                                               |
| --------------------- | -------------------------------------------------------- |
| Time blindness        | A visible countdown and the time the block ends.         |
| Starting a task       | A 5-minute starter on every task.                        |
| Transitions           | A pause between blocks, never straight into the next.    |
| Novelty without chaos | Rotation across a few areas only.                        |
| Guilt                 | None: nothing is late, red or counted against the owner. |

## 2. The rotation

1. **The pool** is every open task whose resting day has come and that is not on the Stuck shelf.
2. **Today's lanes** are at most three areas (`MAX_LANES`). The rotation picks them: areas with a repeat chore due first, then the area worked least recently. The owner can pick instead (`todo.setLanes`), and one tap changes them. Nothing is set up in the morning.
3. **The next area** is, among the lanes that have tasks, the one whose last block ended longest ago. Never the area just worked, unless it is the only one.
4. **Within an area:** a due repeat chore first, then the oldest task. Tasks put off today go last. Never the most-skipped first: that builds a loop of dread.
5. **What shows:** Now, plus one up next (two on the full page). The rotation only suggests: any task can be started at any time.
6. **Not now** (`todo.skip`) sends a task to the back of today. A third Not now in one day rests it until tomorrow. Put off on three different days, it moves to the Stuck shelf, out of the rotation, where three things wait: **Shrink** (Claude splits it into three steps of ten minutes or less), **Park a week** and **Drop**.

## 3. Blocks and breaks

- **Length:** the task's, else its area's, else the owner's setting (`DEFAULT_BLOCK_MINUTES`, 15). The presets are `BLOCK_PRESETS`: 5, 10, 15, 25 and 45. Every Now card has a **Just 5 min** starter (`STARTER_MINUTES`).
- **Breaks** are offered after each block (`DEFAULT_BREAK_MINUTES`, 5). A break is a block too: a timer and a dot on the trail, but not part of the day cap.
- **Start:** Telegram answers "On it with you: `<task>`, 20 min. I'll ping at 14:35." A light stand-in for body doubling.
- **Time's up:** the widget turns amber, because the block waits on the owner. It is never red: red means overdue, and nothing here is. Telegram sends one message, "Time's up on `<task>` (20 min). Done, five more, or stop here?", with **Done**, **+5 min** and **Stop here**. After Done or Stop, a second message offers **Start**, **Break 5 min** and **Done for today**, so there is always a pause between tasks.
- **Overtime** is neutral: a plain "+7 min". One check-in comes at +10: "Still on `<task>`? 10 min past the plan, which is fine." At twice the plan, or an hour over for a long plan, core closes the block as `ranLong`. Long focus is a strength and is never nagged.
- **Running** is neutral. The portal never turns the console's status red: overtime is `warn` at most.

## 4. Limits and the trail

- **A soft day cap** of eight work blocks (`DEFAULT_DAY_CAP`, the owner's `dayCap` setting). Reaching it offers "That's a full day. Close it out?" and nothing is blocked.
- **Done for today** (`todo.closeDay`) closes the day. Unfinished tasks just stay: no rollover, no badge, no count. Starting another block opens the day again.
- **The trail** is one dot per block, in the area's colour: filled for done, a ring for the rest, never a failed mark. A break has no area, so its dot is the neutral one.

## 5. Words

| Where         | Text                                                                                                                 |
| ------------- | -------------------------------------------------------------------------------------------------------------------- |
| Buttons       | Start 15 min · Just 5 min · Not now · Done · +5 min · Stop here · Break 5 min · Done for today · Photo to list       |
| Empty list    | "Nothing on the bench. Add one line to start."                                                                       |
| All resting   | "All clear. Everything's done or resting till later."                                                                |
| Closed day    | "Done for today. 5 blocks, 1 h 40 min. Rest counts too."                                                             |
| Repeat chores | Only ever **Due**. Never "overdue" and never "N days late".                                                          |
| Hidden        | Skip counts (`skipDays`), the block log and the resting day (`notBefore`) are never shown, in any screen or message. |

## 6. Colour

An area is a shape and a state is a colour. The twelve area keys are `rose`, `clay`, `olive`, `sage`, `jade`, `teal`, `blue`, `indigo`, `orchid`, `berry`, `slate` and `sand` (`AREA_COLORS`). They are chosen away from the console's state colours: red `#ff453a` is overdue, amber waits on the owner, gold is the one primary action and violet is selection.

- An area is drawn as a 3 px left bar or an 8 px square beside its name.
- Never as text, a button fill, the timer, or a tint over 8%. Tasks in no area are "Anywhere", in the muted text colour.

## 7. Screens

| Screen                      | Holds                                                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Console card, 288 by 80     | The title, the countdown or the next pick, and one **Done**.                                                        |
| Body, about 400 px          | The Now card, up next, quick add, the trail, one finding, then folded: All tasks, Stuck, Photo to list, Areas.      |
| Full page, in three columns | Now, up next, trail, quick add and photo. Tasks by area and Stuck. Findings, notes, "What am I missing?" and areas. |
| Shopping, under the tasks   | The add field, a line per thing to buy with its tick box and how many, then the Bought fold (section 11).           |

## 8. Photo to list

**Photo to list** is the widget's button, or a photo sent to the bot with the caption "todo". It is one capped Claude call (Haiku) through core's AI service (`todo.fromPhoto`):

- At most three tips, each under 15 words.
- Three to six tasks, each starting with a verb, five to 20 minutes, the easiest win first.
- The first three come ticked, with **Add 3 tasks** and **Start the first one**.
- It never judges the mess, never describes people and never reads documents.
- The photo is never kept.

## 9. Patterns

Patterns are deterministic and free. They read the blocks only:

| Finding     | Fires when                                                                                           | Says                      |
| ----------- | ---------------------------------------------------------------------------------------------------- | ------------------------- |
| `stuck`     | A task was put off on three days.                                                                    | Shrink, park or drop it.  |
| `drift`     | An area has five or more blocks and the median actual over plan is 1.4 or more, or 0.6 or less.      | "Plan 30 instead of 20?"  |
| `repeats`   | The same title was done three or more times at a steady gap.                                         | "Make it repeat?"         |
| `quiet`     | An area has had no block for the longer of 7 days and twice its usual gap, after 14 days of history. | A gentle nudge to look.   |
| `choppy`    | Six or more blocks today averaged under eight minutes.                                               | A block length to try.    |
| `bestHours` | At least 20 blocks, and one band of hours finishes 1.5 times the average rate.                       | The band, as information. |

- The body shows one finding at a time. **Not useful** (`todo.muteFinding`) mutes that kind for 30 days.
- **AI only on the owner's press:** "What am I missing?" (`todo.askInsights`) and Shrink (`todo.shrink`). Each is capped, through core's AI service.
- Notes about how the owner works (`todo.remember`) live in the portal until core's memory (#150) takes portal notes.

## 10. Silas

- Every action is a tool, except the AI buttons: core refuses an AI call inside a tool (#138), so `fromPhoto`, `shrink` and `askInsights` are widget-only, and `muteFinding` is too.
- The shopping list's **Look up prices** and **Add to the Amazon basket** (`shopLookUp`, `shopToAmazon`) are the body's and the bot's presses only: core runs another portal's `ask` write only in a chain the owner started there. Silas answers "where is my shopping list cheapest" from `todo.shopPrices`, and looks up or fills the basket with `deals.findMany` and `amazon.basketAdd` itself, each asking first.
- The portal master's writes ship as `ask`. The owner sets them to `auto` in the hub.
- The nudge that ends in a light, and the light automations, ship off. The owner turns them on.

## 11. Shopping

A thing to buy is not a task: it has no timer, no area and no place in the rotation, so the shopping list is its own section of the body (#980), in the second column under the tasks on the wider layouts.

- **The section:** "Shopping" with its count, one add field ("Milk, eggs x2": Enter adds; a comma between things, `x2` or `2x` for how many), then a line per thing with a tick box, its name and "×2" when more than one. "⋯" opens Remove (taken off without buying it).
- **Bought:** a fold with the last 20 bought, newest first, each with **Put back**.
- **Kept apart:** a line is never in the tasks, the rotation, the timer, patterns, the review, the history, the insights or the daily line. Adding a name already open adds to its quantity.
- **Colour:** the body's rules (section 6): no red, and nothing counts what was missed or how long a line has waited.
- **Telegram:** `/todo shop` lists the open lines with a button each that ticks it bought; `/todo shop add milk, eggs x2` adds. "shopping list" sent alone answers the same.

**Prices** (#983) come from the Deals portal at the time (`todo.shopPrices` calls `deals.compare`): To-do keeps no prices of its own.

- **Each line:** its cheapest store and price (times the quantity when more than one), the store's name opening its page in the browser, and a quiet age ("seen 3 days ago"); "No price yet" when there is none; "Looking…" while a look-up runs.
- **Where to buy:** under the lines, each store that is cheapest for something, with how many things and the subtotal, cheapest first, one line each.
- **Look up prices:** when some lines have no fresh price, saying how many fit in today's AI budget ("Look up 5 · 3 wait for tomorrow"), off when none fit. The owner's press is the OK; it only queues look-ups (`deals.findMany`), within the caps.
- **Add 3 to the Amazon basket:** when some lines are cheapest on Amazon; after it, "Open Amazon to confirm" with the cart link, and the lines that matched nothing named. Nothing is bought: the owner confirms on Amazon's own page.
- **Deals off:** the list works as before, and one quiet line says "Turn on Deals to see prices".
- **Telegram:** `/todo shop` adds each line's cheapest store and price when known, and a "Look up prices" button when some have none.

## 12. Changing this

These rules are the portal's contract with the owner. A change that adds guilt, choices or red needs its reason in the PR: a count of what was missed, a task that nags, one more thing to set up in the morning, or a state that looks like failing.
