# todo

An ADHD-friendly to-do list in categories: add tasks, tell Silas what you are starting and when you are done and it times and logs it, see what you finished, turn photos into tasks, and patterns from what you did.

## What it shows

- **Adding first.** The body opens on the add form: what to do, and its category from a dropdown of the ones there are, with "New category" last. The widget asks for a category on every task; Silas and the bot may still add one without.
- **Areas** (the body calls them categories), each with a name and a colour the owner picks (or the first free one), and the open tasks in them. A task in no area is under "No category".
- **One task at a time on a timer.** The rotation offers the next task, rotating across a few areas so one never eats the day:
  - **Today's lanes:** the owner's pick of one to three areas (`todo.setLanes`), or the rotation's own: up to three areas with tasks, those with a repeating chore due first, then the one worked least recently before today. Anywhere tasks are always in.
  - **The next area:** the lane whose last block ended longest ago; never the one just worked, unless it is the only one with tasks.
  - **Within an area:** a repeating chore first, then the oldest. "Not now" sends a task to the back for the day; a third in one day rests it until tomorrow; put off on three different days, it moves to the **Stuck shelf**, out of the rotation, until it is shrunk, parked or deleted. How often a task was put off never moves it up.
  - A block lasts the task's own minutes, else its area's, else the owner's default (15).
- **The timer card:** while a timer runs, the countdown with Task done, Stop timer and +5 min; otherwise the task that is up next with Start timer and Skip. A timer stopped within its first minute is not kept as a block (a slip, not a pattern); its `todo.timerEnded` still goes out.
- **Said in chat.** "Going to start sweeping the porch" is `todo.start` with the title and `untimed`: a block with no set length that counts up, with no time's-up (a forgotten one ends at four hours, as `ranLong`). "Done" is `todo.stop` with `done`: the task is marked done and the block's minutes stay with it. Silas passes the area the owner names, else the one of their areas the task plainly belongs in; a new task that still has none goes in "Other", from every door. The manifest's keywords ("going to start", "starting", "done", "finished") bring To-do's tools to those messages.
- **The numbers and the past:** tiles for the tasks done today, in the last seven days and over all time, and still open; done per category; and "Done and dropped", the past tasks, each with the minutes its timers ran, with Put back. Nothing leaves the table when it leaves the list: a done task stays `done`, and `todo.remove` on an open task makes it `dropped` (`todo.reopen` puts either back). `todo.remove` on a done or dropped task deletes it.
- **A look over the list** (`server/review.ts`, no AI): under the numbers, the first one or two things that stand out about the list itself, each one line with "Not useful" (that kind stays hidden for 30 days). Two lines of findings at most in the body, the board's own finding included. One finding of each kind at most, the ones to act on first: a task added and let go again and again (`comesBack`), a category with four or more tasks waiting three weeks and none done in that time (`backlog`), a category with more than twelve open tasks (`split`), tasks in no category or four or more left in "Other" (`loose`), categories that only ever held the one task open in them (`merge`), the category whose tasks were dropped most in 60 days (`mostDropped`) and the one with the most done in 30 (`mostDone`). Silas reads the same with `todo.review`.
- **Today's trail** (the portal's page only): one dot per block, the minutes focused and the tasks done. "Done for today" closes the day; starting another block opens it again.
- **The shopping list** (`server/shopping.ts`, `ui/shopping.tsx`): things to buy, never tasks. A section under the tasks with one add field ("milk, eggs x2", `parseShopAdd()` in `quick.ts`), a line per thing with its tick box and how many, Remove under "⋯", and a Bought fold (the last 20) with Put back. Adding a name already open (any case or spacing) adds to its quantity. Nothing the tasks feed reads `todo_shopping`: not the board, the rotation, the timer, patterns, the review, the history, the insights or the daily line.
- **Photo to list, patterns and notes** (`server/photo.ts`, `patterns.ts`, `insights.ts`, `notes.ts`): see below.

## Actions

Reads (Silas's tools, `auto`): `todo.board` (the whole board), `todo.shopping` (the open lines, oldest first, and the last 20 bought), `todo.shopPrices` (each open line's cheapest store and price from Deals, the stores to buy at and the look-ups left today; `available: false` when Deals is off), `todo.next` (the running block and up to three picks), `todo.areas`, `todo.history` (the past tasks, done and dropped, newest first, with the counts and the counts per area), `todo.patterns` (`days`, 7 to 90), `todo.review` (the look over the list: its findings and the counts per category), `todo.notes`, and `todo.insights` (the last "what am I missing", the widget only).

Writes (Silas's tools, `ask` until the owner says otherwise):

- Tasks: `todo.add`, `todo.addMany` (with the photo `suggestion` they came from), `todo.update`, `todo.done` (by id or title; ends its block; a repeating chore comes back `repeatDays` after), `todo.reopen`, `todo.snooze` (tomorrow by default; a stuck task parked this way starts afresh), `todo.skip` ("Not now"), `todo.remove`.
- Areas: `todo.setArea` (make, rename, recolour, its block length), `todo.removeArea` (its tasks stay, in no area).
- Timers: `todo.start` (by id; by title, added if no open task has it; else the rotation's first pick), `todo.takeBreak`, `todo.stop` (`done`, `switched` or `stopped`), `todo.extend`, `todo.setLanes`, `todo.closeDay` (answers the day's line), `todo.setSettings` (block, break, chime, day cap).
- Notes: `todo.remember`, `todo.forget`.
- The shopping list: `todo.shopAdd` (1 to 30 things, each a name with an optional quantity and note; `via: "widget"` from the body, else the line is Silas's), `todo.shopBought` (by id or name; `bought: false` puts it back), `todo.shopRemove` (`ask`, takes a line off without buying it), `todo.shopLookUp` (`deals.findMany` for the lines with no fresh price, within today's budget; answers its note) and `todo.shopToAmazon` (`amazon.basketAdd` for the lines cheapest on Amazon, with their quantities; answers what went in, what matched nothing and the cart link the owner confirms on Amazon). The last two reach the other portals' `ask` writes, which core runs only in a chain the owner started (a press in the body or a Telegram button), so they are the widget's and the bot's only (`tool: false`): Silas reads `todo.shopPrices` and calls `deals.findMany` and `amazon.basketAdd` itself, each asking first.

The widget only (`tool: false`): `todo.muteFinding` (30 days), and the three that call Claude, within the home's caps: `todo.fromPhoto`, `todo.shrink` (Claude's steps first, then the steps added in the task's area and the task deleted, in one batch) and `todo.askInsights`.

Tasks added through an action are recorded with the source `widget`; the bot's are `telegram` and a photo's `photo`.

## Events

- `todo.updated` (retained): `{ at }`, whenever the list, the areas, a timer or the shopping list change, for the widget.
- Named events (ADR-0026), not retained, ids and times only:
  - `todo.added`: `{ taskId, areaId, at }`, a task added (a repeating chore's next one too).
  - `todo.taskDone`: `{ taskId, areaId, at }`, a task marked done.
  - `todo.timerStarted`: `{ sessionId, kind, minutes, endsAt }`, a block (`work`) or a break started.
  - `todo.timeUp`: `{ sessionId, kind, at }`, once when a running block's time runs out.
  - `todo.itemBought`: `{ itemId, quantity, at }`, a shopping line ticked bought (once per tick). A named event holds no free text (ADR-0026), so a listener reads the line's name from `todo.shopping` by its id.
  - `todo.timerEnded`: `{ sessionId, kind, outcome, minutes, at }`, a block ended: `done`, `switched`, `stopped`, or `ranLong` when the tick ended it.

## Jobs

`todo.weeklyReview`, Sunday at 18:00: sends the first two list review findings the owner has not muted, as the alert `todo.listReview`. Nothing while that alert is off, or when nothing stands out.

`todo.tick`, every 30 seconds (quiet, no catch-up). A running block past its end gets its time-up (the alert and the light cue); ten minutes past it, one check-in; past twice its plan (an hour over at most) it ends by itself as `ranLong`. Each step is marked on the block's row first, so nothing sends twice, and a timer survives a restart: it lives in `todo_sessions`, not in memory.

## Alerts

The two timer alerts start on: the owner started the timer, so its end is news they asked for. The weekly look starts off.

- `todo.timeUp`: "Time's up on **sort the mail** (15 min). Done, five more, or stop here?" with Done, +5 min and Stop here; ten minutes later "Still on ...?" once (key `<block id>/over`). A break's says "Break's over." with Start next and Done for today. The key is the block's id.
- `todo.nextUp`: after Done or Stop here on a time-up, the next pick with Start, a break and Done for today. The key is the ended block's id.
- `todo.listReview` (off until `cli alerts on todo.listReview` or the hub's Alerts page): once a week, "**Your list this week**" and one or two findings, sent without a sound, with no buttons. The key is the day it was sent.

In quiet hours an alert does what its `quiet` setting says, and the default holds it until they end. To have the time-up anyway: `cli alerts set todo.timeUp quiet=send`.

## Portal master

- **Knows:** its catalog lines and the daily line, such as "3 done · 5 timed blocks, 1 h 40 min: Home, Admin" (deterministic, from its own tables).
- **Nudges:** `todo.timeUpCue`, a short breath of light when a timer runs out, beside the message; resolved by `todo.timerEnded` for that block. It ships off: `cli` or the hub turns it on, and its light needs the light action at `may: auto`.
- **May:** reads auto, writes ask. **Learns:** memory, and the outcomes of `todo.timeUpCue`.

## Telegram

- `/todo`: what is on now (the running block "until 14:35", in the owner's time zone) or the next pick, then up next, with Start, Just 5 min, Not now and Done. The words "todo", "to do", "to-do" or "tasks" sent alone answer the same.
- `/todo shop`: the shopping list, each line's cheapest store and price when Deals knows one, with a button per line that ticks it bought (`/todo shop got <id>`) and "Look up prices" (`/todo shop lookup`) when some have none. `/todo shop add milk, eggs x2` adds: a comma between things, `x2` or `2x` for how many. "shopping list" sent alone answers the same.
- `/todo add sort the mail 15m #home`: quick add (`quick.ts`): the title, a block length, an area (made if it is new).
- The buttons' commands, ids only: `/todo start [<id> [<minutes>]]`, `/todo start <quick line>`, `/todo done [<id>]`, `/todo skip <id>`, `/todo stop [done]`, `/todo more [<n>]`, `/todo break [<n>]`, `/todo close`, `/todo addphoto <suggestion id> [go]`.
- **A photo** whose caption starts with "todo", "to do", "to-do" or "tasks": the rest of the caption is the question. Claude reads it (one capped call) and the reply gives what it shows, up to three tips and the tasks, with "Add these" and "Start the first one". The photo is never kept.

## Data

In core's database only (ADR-0013); nothing is exported unless the owner sets a folder. Tables, each `general`:

- `todo_areas`: the areas (name, colour, block length).
- `todo_tasks`: the tasks, open and done, with their "Not now" counts and the Stuck flag.
- `todo_sessions`: every timed block, work or break, kept after its task is deleted: it is what patterns read.
- `todo_days`: one row per day the rotation touched: the owner's lanes and when the day was closed.
- `todo_settings`: the timer's defaults and the muted finding kinds (one row).
- `todo_suggestions`: what Claude made of a photo (never the photo), so a button can add its tasks later.
- `todo_insights`: the "what am I missing" read-outs.
- `todo_shopping`: the shopping list's lines (name, quantity, note, `open`, `bought` or `removed`, where it was added, when bought).
- `todo_notes`: notes on how the owner works. They move to core's memory once #150 gives a portal an API to write to it.

**Prices** are never kept here: `server/prices.ts` reads them from Deals (`deals.compare`, in `uses`) each time, with To-do's own schemas, and `deals.huntDone` (in `listens`) only sends `todo.updated`, so the section reads them again when a look-up ends.

**Ordered on Amazon** (#1019): `amazon.ordered` (in `listens`) carries an order's id and counts only. The listener reads that order through `amazon.order` (in `uses`) and ticks each open shopping line whose name is the words a product the cart sent was asked for, as `todo.shopBought` does by name; a line already ticked stays as it is, so the same order never ticks twice.

Nothing to connect: an empty home is ready.
