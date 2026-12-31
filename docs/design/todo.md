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

## 2. Days and the Backlog

One model (ADR-0055, which has the carry-over research and what became of the old rotation, lanes, Stuck shelf and snooze): **every open task is on a day or in the Backlog.**

1. **A task has one `day`**, an owner day, or null for the Backlog. A new task goes on today unless a day or the Backlog is named: `day` on `todo.add`, `todo.addMany` and `todo.update`, or a day word at the end of the quick line ("call the vet tomorrow", "mow the lawn saturday 25m", "sort the shed backlog"). Ordinary words stay in the title: "sat" and "sun" are no day words (only "saturday" and "sunday"), and "backlog" after "the", "a" or "my" is the title's ("review the backlog").
2. **Today's list** is the open tasks planned for today or an earlier day, plus the ones done today (ticked until the day ends; unticking is the undo). **A day to come** shows the open tasks planned for it; **a past day**, what was done on it. `todo.days` reads one day or up to two weeks in a row (`MAX_DAYS_READ`), with the Backlog.
3. **Carry-over is a view.** An open task whose day has passed is `carried`: it shows on today's list, muted, after today's own, and nowhere else. Nothing is written at midnight and nothing is sent. The owner settles the carried tasks as one compact group: **Keep all** puts them on today, **Backlog all** in the Backlog (`todo.settle`, every carried task or the ones named). **Drop** is one task at a time (`todo.remove`), never in bulk. Doing a carried task, or starting its timer, needs no settling first.
4. **The Backlog** is the open tasks on no day, oldest first. A Backlog row has no start of its own: its moves hold the timer wheel, set to its timer length (`blockMinutes`: the task's, else its category's, else the owner's 15), and **Start** (`todo.start`). A task gets there only by the owner's move. Starting a Backlog task does not move it; done, it shows ticked on today.
5. **Move to a day** (`todo.plan`, which still answers to `todo.snooze`): tomorrow when no day is given, null for the Backlog, today to take a task out of it. A day gone by is refused. A repeat chore's next one is planned for its day (`repeatDays` after it was done). Unticking a task whose day has gone by brings it back on today; any other keeps its day.
6. **What next** (`todo.next`, `Board.next`) picks from today's list only, rotating across the areas on it: the tasks planned for today first, then the carried ones, then the ones put off today. The next area is the one whose last block ended longest ago, never the one just worked unless it is the only one with tasks. Within an area: a due repeat chore first, then the oldest. Never the most-skipped first: that builds a loop of dread.
7. **Not now** (`todo.skip`) sends a task to the back of today's order for the rest of the day, and nothing else: nothing is counted and nothing moves.
8. **Shrink** (`todo.shrink`, one capped Claude call on the owner's press) splits any open task into up to three steps of ten minutes or less, on the same day or in the Backlog.
9. **What shows:** Now, plus one up next (two on the full page). What next only suggests: any task, on any day or in the Backlog, can be started at any time.

## 3. Blocks and breaks

- **Length:** the task's, else its area's, else the owner's setting (`DEFAULT_BLOCK_MINUTES`, 15). A row's moves set a task's on the **timer wheel** (`plugins/todo/ui/wheel.tsx`): a short column of minutes that turns like a phone's timer, 5 to 120 in fives plus the task's own length when it is off that grid, no seconds, the middle row the pick, with **Start** beside it. It turns by the mouse wheel (a notch a row), a click on a row and the keyboard (Up, Down, Home, End), and saves the length once it rests (`todo.update`). The category editor and a photo's list keep the presets, `BLOCK_PRESETS`: 5, 10, 15, 25 and 45. Every Now card has a **Just 5 min** starter (`STARTER_MINUTES`).
- **Breaks** are offered after each block (`DEFAULT_BREAK_MINUTES`, 5). A break is a block too: a timer and a dot on the trail, but not part of the day cap.
- **Start:** Telegram answers "On it with you: `<task>`, 20 min. I'll ping at 14:35." A light stand-in for body doubling.
- **Time's up:** the widget turns amber, because the block waits on the owner. It is never red: red means overdue, and nothing here is. Telegram sends one message, "Time's up on `<task>` (20 min). Done, five more, or stop here?", with **Done**, **+5 min** and **Stop here**. After Done or Stop, a second message offers **Start**, **Break 5 min** and **Done for today**, so there is always a pause between tasks.
- **Pause** (`todo.pause`, `todo.resume`) holds a running block or break: the clock stands still, no time's-up is sent, and the pause is never counted in the block's minutes. One left paused as long as the longest block (four hours) ends as `stopped`.
- **Overtime** is neutral: a plain "+7 min". One check-in comes at +10: "Still on `<task>`? 10 min past the plan, which is fine." At twice the plan, or an hour over for a long plan, core closes the block as `ranLong`. Long focus is a strength and is never nagged.
- **Running** is neutral. The portal never turns the console's status red: overtime is `warn` at most.

## 4. Limits and the trail

- **A soft day cap** of eight work blocks (`DEFAULT_DAY_CAP`, the owner's `dayCap` setting). Reaching it offers "That's a full day. Close it out?" and nothing is blocked.
- **Done for today** (`todo.closeDay`) closes the day: what next offers nothing more today. Unfinished tasks keep their day and show tomorrow as carried, until the owner settles them: no badge, no count, nothing sent. Starting another block opens the day again.
- **The trail** is one dot per block, in the area's colour: filled for done, a ring for the rest, never a failed mark. A break has no area, so its dot is the neutral one.

## 5. Words

| Where         | Text                                                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Buttons       | Start 15 min · Just 5 min · Not now · Done · +5 min · Stop here · Break 5 min · Done for today · Keep all · Backlog all         |
| Empty list    | "Nothing on the bench. Add one line to start."                                                                                  |
| Today clear   | "All clear for today." The Backlog and the days to come stay one press away.                                                    |
| Carried       | "Carried over", muted, as one group with **Keep all** and **Backlog all**. Never "late", "overdue" or "missed".                 |
| The Backlog   | "Backlog", each task with its timer length: "Sort the shed (15 min)", and a start.                                              |
| Closed day    | "Done for today. 5 blocks, 1 h 40 min. Rest counts too."                                                                        |
| A copy        | A title an open task already has (any case or spacing) adds nothing: "Already on the list: **Sort the mail**", from every door. |
| Repeat chores | Only ever **Due**. Never "overdue" and never "N days late".                                                                     |
| Hidden        | How long a task has been carried, how often it was put off, and the block log are never shown, in any screen or message.        |

## 6. Colour

An area is a shape and a state is a colour. The twelve area keys are `rose`, `clay`, `olive`, `sage`, `jade`, `teal`, `blue`, `indigo`, `orchid`, `berry`, `slate` and `sand` (`AREA_COLORS`). They are chosen away from the console's state colours: red `#ff453a` is overdue, amber waits on the owner, blue glass is the one primary action and violet is selection.

- An area is drawn as a 3 px left bar or an 8 px square beside its name.
- Never as text, a button fill, the timer, or a tint over 8%. Tasks in no area are "Anywhere", in the muted text colour.
- **The categories strip** (#1313) is the legend for those bars: one chip per category over the lists, in the owner's order, with its 8 px square, its name and what is open in it. A press narrows the day, the Backlog and the week to that category and the chip reads as pressed; a second press shows the rest. The choice is the screen's only: nothing is saved or sent, and what next is still picked from the whole list. **Edit** at the strip's end opens the editor under it (add, rename, recolour, a timer length, delete), each category on one line where it fits.

## 7. Screens

The body is an easy list of the day with the Backlog beside it (#1096, ADR-0055). It has two views, switched in its header like the GitHub portal's Pulls and Board and kept while the body is open (never a setting): **List** and **Rooms** (section 12). The List, from the top: one add line with **Photo to list** beside **Add** (section 8), **Daily** (section 13), a photo's loose list while one is open, the timer strip while a timer runs, the categories strip (section 6), then the day and the Backlog, and everything else folded under them.

| Screen                     | Holds                                                                                                                                                                                                                                                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Console card               | What was done today of what is planned, over a thin line filled by it; what is on now with its countdown, else the Backlog task that has waited longest with how long, else the next pick with its length; how many of the Daily items are done ("2 of 3 daily", section 13) and how many wait in the Backlog (#1315). |
| Pane, 656 px (two columns) | The add line, the timer strip and the categories strip across the top; the day on the left, the Backlog on the right; the folds under both.                                                                                                                                                                            |
| Narrow body, about 360 px  | One column: the add line, the timer strip, the day, the Backlog, the folds.                                                                                                                                                                                                                                            |
| Full page, the week        | The add line and the timer strip on top; seven days side by side, Monday first, and the Backlog as a column at the right (#1098); the folds under the week.                                                                                                                                                            |
| Shopping, in its fold      | The add field, a line per thing to buy with its tick box and how many, then the Bought fold (section 11).                                                                                                                                                                                                              |
| Rooms, the second view     | The timer strip while a timer runs; each room with its open tasks, its kept photos and what the owner does with it; the add-a-room field; the photos in no room last (section 12).                                                                                                                                     |

- **The add line** reads the quick line Telegram reads (`plugins/todo/quick.ts`): "sort the mail 25m #home tomorrow" is a 25-minute task in Home, on tomorrow. It never refuses: a line with no `#tag` goes in "Other", and a category whose name has spaces is matched whole ("#Garden Shed"). With no day word, the task goes on the day being looked at (today when that is a past day). A title already open adds nothing: the line says where that task is and points at its row.
- **The timer strip** is one line: the task, the countdown and when it ends, **Done** (the blue action while a block runs), **Pause** (**Resume** once paused; a break pauses too), **+5 min** and **Stop here**; where there is no room, the buttons take a line of their own. Time's up turns it amber, never red. After Done or Stop here it names the next pick with its own **Start · 10 min** (one press, nothing starts by itself), beside the pause, **Break 5 min** and **Done for today** (#1437); a closed or full day is one quiet line. Nothing running and nothing to say: no strip.
- **The day** has ‹ and › to step one day at a time and **Today** to come back. Today is the board's list: the open tasks planned for today, then the carried ones, then the ones ticked today, still ticked and muted until the day ends (unticking is the undo). Another day is `todo.days` for that day: what is planned for a day to come, what was done on a past one. Today's header ends in **the tally** (#1312): how many tasks were done today, larger than the words beside it, and how many in the last seven days. It counts what was done and nothing else: never what is left, late or missed. Another day's header has none; on the full page it is in the week's header while this week shows.
- **A row** is the category's 3 px bar, a tick box and the title; an open row on today's list shows its length after the title, muted ("10 min": its own, else its category's). A row has no start of its own (the owner, 2026-11-27: a start on every row was clutter), except the next pick's (`Board.next[0]`) while no timer runs: **Start · 10 min** starts it in one press (#1437). "More" opens the row's moves under it: move to today, tomorrow, a picked day or the Backlog; its timer (the timer wheel and **Start**, section 3); the category; **Rename**, **Just 5 min**, **Not now** (today's rows), **Shrink it** and **Drop**. **Shrink it** opens a review panel with Claude's suggested steps, each editable and removable, **+ Add a step** and **Confirm split**; nothing lands on the list before Confirm split (the owner, 2026-11-27).
- **Carried tasks** are one muted group at the end of today's open rows, "From earlier days", with **Keep all** and **Backlog all**. Each still ticks, starts and opens its moves; cancelling is one task at a time (**Drop**). Never red, never "late".
- **The Backlog** is the open tasks on no day. Its rows have no start of their own (one on every row was too much): each starts from the timer in its moves, and starting one does not move it.
- **Dragging** (#1311) is one more way to do a row's "Move to". An open row pressed with a mouse or a pen and moved a few pixels lifts as a small label that follows the pointer. The day in view when it is today or to come, each day of the week that has not gone by, and the Backlog take the drop, marked with a hairline in the accent while the row is held over them; the drop is `todo.plan` with that day, or null for the Backlog. A row of a photo's loose list (section 8) lifts the same way, and also onto a room's chip, which shows while it is held. A drop where the task already is, a release anywhere else and Escape change nothing. A drag never reorders a list (the order stays the server's), a done row and a touch never drag (a touch scrolls), and the row's moves stay for the keyboard. It is built on pointer events: the desktop shell's webviews keep their native drop handler, which takes HTML5 drag events on Windows.
- **The folds**, closed until pressed: Shopping (with its count), About your list (the one finding, when there is one), Done and dropped, and last Numbers (four small counts in one row, done by category, today's blocks). The numbers are kept and kept quiet: the one the owner reads is the tally in today's header.
- **The console card** has no button of its own: the whole tile opens the portal. Its one large figure is the count done today, "of N" beside it when anything is planned. Beside it, the running block's title over its countdown ("paused" for one held, amber "time's up" past its end, never red); else "Done for today" on a closed day (#1437); else the open Backlog task that has waited longest over how long, in owner days ("waiting 12 days", "waiting since today" on its first day); else, with an empty Backlog, the next pick over its length, else "All clear for today" or "Nothing on today". A task keeps no time it went into the Backlog, so the one that has waited longest is the one made first. The `line` view, the tile's one-line form, and the `now` view say the same in words: the running block, else "Done for today" on a closed day ("Done for today · 2 done"), else the Backlog task that has waited longest, else the next pick, else "2 done today", else how many are open.
- **The week** (the full page, `plugins/todo/ui/week.tsx`) reads `todo.days` for seven days in one call, Monday first; today's column comes from the board, as in the pane. ‹ and › step a week at a time and **This week** comes back. Each day shows its weekday and date, then its tasks as stacked rows (the title wraps, its "more" sits under it): what is planned on a day to come; today's open tasks, the carried group and what was done today; what was done on a past day. Today's column is marked calmly: "Today" in its header and the card surface, never blue. A day to come or today has **+ Add** at its foot, the same quick line, on that day unless it names another. Every row starts from its moves. Moves are the row's own (to a day, the Backlog, out of it, rename, the timer, drop), or a drag onto another day or the Backlog. The folds add **Patterns and notes** (patterns, notes, "What am I missing?"). Narrower than about 1,050 px the week scrolls sideways inside itself rather than squeeze a day under a short title.
- **A finding that asks carries the button that does it** (`FINDING_BUTTON` in `plugins/todo/ui/patterns.tsx`): "no category" names the task and gives it one from a pick. A finding that only says something has only **Not useful**.

## 8. Photo to list

**Photo to list** is one step of the List view, tied to no room: the button beside **Add** opens it, and a photo (taken, chosen or pasted) with an optional question goes on **Get tips and tasks**. A photo sent to the bot whose caption says "todo" takes the same path (ADR-0057):

- **The photo is kept first,** with its room (the body's is in no room) and the day, in the data home under To-do's blobs, until the owner deletes it. A cap or a missing key costs the list, never the photo. The Rooms view's photos in no room place it in a room.
- **The room comes from the owner's words,** in Telegram: the caption names it, never the picture. With rooms set up and none named, the bot asks "Which room is this?" with a button per room. The body asks for no room: where a task goes is chosen when it is moved.
- **One capped Claude call** (Sonnet, through core's AI service; ADR-0098): at most three tips, each under 15 words, and up to five tasks, each starting with a verb, five to 20 minutes, the easiest win first. It names the kind of space, then works down what is out of place, the usual jobs of that kind of space for what the photo shows (a kitchen: the dishes, the sink, the counters, the stove, the floor) and a deep clean (inside the microwave, the oven, the fridge shelves). It never judges the mess, never describes people and never reads documents.
- **Five at a time** (ADR-0099). The bot's reply ends with what comes after ("After these: the counters and the floor, then a deep clean."). **Ready for next 5?** is under "Added N tasks", and under "Done" when the last photo task in a room is finished: the kept photo is read again, told what was already made from it, and the next five wait like the first, with **Add these**. The button carries the photo's id, so an old one still answers; typed, "next five from the garage photo" does the same. A list that still waits is shown again, with **Skip these, next 5**. When nothing is left the reply says so in one line.
- **The list waits loose.** Its tasks are numbered, and a number stays with its task: "the second one" means the same task two messages later. Nothing in it is a task, and only what the owner moves is kept.
- **In the body** it is a panel at the top of the List view, "From your photo", whatever door started it: the summary, the tips folded under one line, and a row per task with its length. A row drags onto today, a day (the day in view, or a day of the week page) or the Backlog; while one is held, the rooms' chips take the place of the buttons under the rows (so nothing under the panel moves), and a row let go on one goes in that room's Backlog: a room says where, not when. A row's **⋯** does all of that without a drag (Today, Tomorrow, a day, Backlog, each room), and **×** takes it off the list. Under the rows: **Add all to today**, **All to the Backlog** and **Discard the rest** (the list is put away; the photo stays). A row moved is `todo.suggestionAdd` with its number in `only`; the list closes by itself once its last row is placed or taken off, and one left alone is no longer offered after 24 hours. Only inside To-do: there is no drop onto another portal.
- **Worked out by talking.** "Drop 2", "make 3 ten minutes", "add a bin run", "it's the study", "put the first one on tomorrow": Silas changes the stored list with tools that call no AI. "Add them" puts what is left on the list, in the photo's room. The body's loose list and the bot's buttons work on the same list; the bot's photo flow keeps its words and its buttons.
- **The room keeps its photos,** newest first: "when did I last photograph the study?" has an answer. Photos keeps its own copy of a photo sent to the bot; deleting one does not delete the other.

## 9. Patterns

Patterns are deterministic and free. They read the blocks only:

| Finding     | Fires when                                                                                                                                        | Says                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| `drift`     | An area has five or more blocks and the median actual over plan is 1.4 or more, or 0.6 or less.                                                   | "Plan 30 instead of 20?"  |
| `repeats`   | The same title was done three or more times at a steady gap.                                                                                      | "Make it repeat?"         |
| `quiet`     | An area with tasks on today's list or in the Backlog has had no block for the longer of 7 days and twice its usual gap, after 14 days of history. | A gentle nudge to look.   |
| `choppy`    | Six or more blocks today averaged under eight minutes.                                                                                            | A block length to try.    |
| `bestHours` | At least 20 blocks, and one band of hours finishes 1.5 times the average rate.                                                                    | The band, as information. |

- The Stuck shelf and its `stuck` finding are gone (ADR-0055): a task the owner keeps putting off goes to the Backlog by their own move, and nothing counts put-offs.
- The list review (`todo.review`, `server/review.ts`) reads the tasks alone. Its finding of a category with tasks waiting three weeks is `waiting` (it was `backlog`), so "Backlog" means one thing.
- **A finding that asks carries the button that does it** and names what it means (#1095): `drift` (Use 30 min), `repeats` (Repeat every 7 days), `quiet` (Start a 10-minute one, on its `taskId`), `choppy` (Use 15 min), and the review's `loose`, which names the oldest task in no category or in "Other" (`taskId`) for a button that gives it a category. Every other kind (`bestHours`, `comesBack`, `waiting`, `split`, `merge`, `mostDropped`, `mostDone`) says what it sees and never ends in a question.
- The body shows one finding at a time. **Not useful** (`todo.muteFinding`) mutes that kind for 30 days.
- **AI only on the owner's press:** "What am I missing?" (`todo.askInsights`) and Shrink (`todo.shrink`). Each is capped, through core's AI service.
- Notes about how the owner works (`todo.remember`) live in the portal until core's memory (#150) takes portal notes.

## 10. Silas

- Every action is a tool, except the AI buttons: core refuses an AI call inside a tool (#138), so `fromPhoto`, `shrink` and `askInsights` are widget-only, and `muteFinding` and `roomPhoto` (a picture's bytes) are too. A photo's list is changed and added through tools that call no AI (section 8).
- The shopping list's **Look up prices** (`shopLookUp`) is the body's and the bot's press only: core runs another portal's `ask` write only in a chain the owner started there. Silas answers "where is my shopping list cheapest" from `todo.shopPrices`, and looks up with `deals.findMany` itself, asking first.
- The portal master's writes ship as `ask`. The owner sets them to `auto` in the hub.
- The nudge that ends in a light, the quiet-room message (section 12) and the light automations ship off. The owner turns them on.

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
- **Deals off:** the list works as before, and one quiet line says "Turn on Deals to see prices".
- **Telegram:** `/todo shop` adds each line's cheapest store and price when known, and a "Look up prices" button when some have none.

## 12. Rooms

A room (ADR-0055 point 8, #1097) is where a task is, beside its category: the category is the kind of work and carries the colour, so a task keeps both. Rooms are the owner's data, kept in the home, and set up once.

- **Their own view** (section 7): the body's **Rooms**, beside the List, switched in its header. Rooms are not tangled with photos any more: no room starts a photo, and a photo's list is placed into rooms from the List view (section 8).
- **Added one at a time** (#1314): the Rooms view has one field and **Add** (`todo.setRooms` with the list and the new name, last); Silas can take the list too. Nothing else makes a room: a task given a name that is not one is refused, so the list stays the owner's. A room's **Remove** asks once and says its tasks and photos stay, in no room. The body never pushes any of it.
- **By room:** the view groups every open task by room in the owner's order, "No room" last, with the day's own rows; "No room" shows its count and keeps its rows behind a **Show**, since they are the rest of the list the List view shows already (#1111). A row's moves get a **Room** select once rooms exist. Under its rows a room has the two things the owner does with it: **Add a task here** (the quick line, added in that room, on today unless the line names a day) and **Put tasks here** (the open tasks in no room, each one tick away from this room). Silas answers "what's left in Example Room?" from `todo.rooms`.
- **Photos:** a room with kept photos says how many and when the last was taken, and its **Photos** opens them newest first. The photos in no room sit in one quiet group at the end, each with its room pick and **Delete**.
- **Quiet:** a room with nothing done in it for the owner's `roomQuietDays` (14) is quiet, counted from the later of its last done task and the day it was set up. The view says so in one muted line, "Nothing done in 16 days": never red, never a count of what was missed.
- **The cue** (`todo.quietRoom`) ships off. Once the owner turns it on, the daily job names one room a day at most, the quietest, and each room once per quiet spell; a task done there ends it.

## 13. Daily

**Daily** (#1474) is the list of things done every day, at the top of the List view: under the add line, above today's list, seen every time without a click. It is not a task list: an item has no day, no timer, no category and no place in the rotation, and it is ticked once per Daily day.

- **A Daily day** turns at 04:00, not midnight: a tick at 00:30 counts for the night before. A new Daily day starts with every item unticked; nothing is written when it turns.
- **The section:** "Daily" with how many are done ("2 of 3 done"), a row per item in the owner's order (a tick box and the title; ticking again unticks), then **+ Daily item**, which opens one field (Enter adds, Escape closes). With no items the section is only its **+ Daily item**, which sits in the add line beside **Photo to list** (#1496). Once every item is ticked the section folds to one line, "Daily · all 3 done", which opens on a click; a new Daily day opens it again.
- **A row's ⋯:** **Rename** in place, **Red light** and **Remove**, which asks once in the row.
- **The red light** (#1475, ADR-0094): if the item isn't ticked by its time, a colour bulb turns red and stays red until it is, and Red Light counts it. **Red light** opens in place a time and the colour bulbs (one another rule holds shows taken); **Set** is the owner's press, and nothing turns red before it. A set item shows a quiet chip, "by 23:00 · Example Lamp", which opens **Change time**, each bulb's **Back after** and **Remove light**. While the lights portal's lock still asks first, one amber line says so with **Allow**. Removing an item with a red light removes its rule first. The rule is core's (an owner goal of To-do's `todo.daily` nudge, keyed by the item's id), changed only from a click; another portal's rule never shows in Daily.
- **Words and colour:** "Daily" and "done"; never "late", "overdue", "missed" or a streak, and nothing counts what wasn't done. No red in the body: the chip is quiet and the lock line amber at most; the red is the bulb's.
- **The console card** adds "2 of 3 daily" to its line while the list has items.

## 14. Changing this

These rules are the portal's contract with the owner. A change that adds guilt, choices or red needs its reason in the PR: a count of what was missed, a task that nags, one more thing to set up in the morning, or a state that looks like failing.
