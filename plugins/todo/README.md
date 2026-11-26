# todo

An ADHD-friendly to-do list in categories, planned by the day with a Backlog: add tasks to a day, tell Silas what you are starting and when you are done and it times and logs it, see what you finished, work a room's photo into a list with Silas, and patterns from what you did.

## What it shows

- **Adding first.** The body opens on the add form: what to do, and its category from a dropdown of the ones there are, with "New category" last. The widget asks for a category on every task; Silas and the bot may still add one without.
- **Areas** (the body calls them categories), each with a name and a colour the owner picks (or the first free one), and the open tasks in them. A task in no area is under "No category".
- **Rooms** (ADR-0055 point 8, #1097, `server/rooms.ts`, `ui/rooms.tsx`): the rooms of the owner's home, beside the categories: a category is the kind of work and carries the colour, a room is where it is. The owner types the list once, one room per line, in the body's **Rooms** fold or by telling Silas (`todo.setRooms`); nothing else makes a room, so a name that is not one is refused on a task. The fold then shows every open task grouped by room in the owner's order, "No room" last (its count, and its rows behind a **Show**: they are the rest of the list, which the day and the Backlog show already), each room with its open count and, when it is **quiet**, one muted line ("Nothing done in 16 days"). A room is quiet when nothing was done in it for the owner's `roomQuietDays` (14 unless changed with `todo.setSettings`), counted from the later of its last done task and the day it was set up. A row's moves get a **Room** select once rooms exist. Room names are the owner's data: never in code, tests, docs or logs.
- **Days and the Backlog** (ADR-0055, `docs/design/todo.md` section 2). Every open task is on a day (`day`) or in the Backlog (`day` null); a new one goes on today unless a day or the Backlog is named.
  - **Today's list:** the open tasks planned for today, then the ones **carried** over from an earlier day (`carried`: read, never written; nothing moves at midnight and nothing is sent), then the ones done today. The owner settles the carried ones as one group, **Keep all** or **Backlog all** (`todo.settle`), or drops one (`todo.remove`).
  - **The Backlog:** the open tasks on no day, oldest first, each with its timer length (`blockMinutes`: the task's own minutes, else its area's, else the owner's default of 15), started in one press without leaving it.
  - **What next** picks from today's list only, rotating across the areas on it: the tasks planned for today, then the carried ones, then the ones put off with "Not now" today; within an area a repeating chore first, then the oldest; never the area just worked unless it is the only one with tasks. "Not now" only changes today's order.
- **The timer card:** while a timer runs, the countdown with Done, Pause (Resume once paused), +5 min and Stop here (a break: Pause, +5 min and End break); otherwise the task that is up next with Start timer and Skip. A timer stopped within its first minute is not kept as a block (a slip, not a pattern); its `todo.timerEnded` still goes out. A paused timer holds its clock: no time's-up, and the pause is never counted (resuming moves the block's start and end on by its length); one left paused for four hours ends as `stopped`.
- **Said in chat.** "Going to start sweeping the porch" is `todo.start` with the title and `untimed`: a block with no set length that counts up, with no time's-up (a forgotten one ends at four hours, as `ranLong`). "Done" is `todo.stop` with `done`: the task is marked done and the block's minutes stay with it. Silas passes the area the owner names, else the one of their areas the task plainly belongs in; a new task that still has none goes in "Other", from every door. The manifest's keywords ("going to start", "starting", "done", "finished") bring To-do's tools to those messages.
- **The numbers and the past:** tiles for the tasks done today, in the last seven days and over all time, and still open; done per category; and "Done and dropped", the past tasks, each with the minutes its timers ran, with Put back. Nothing leaves the table when it leaves the list: a done task stays `done`, and `todo.remove` on an open task makes it `dropped` (`todo.reopen` puts either back). `todo.remove` on a done or dropped task deletes it.
- **A look over the list** (`server/review.ts`, no AI): under the numbers, the first one or two things that stand out about the list itself, each one line with "Not useful" (that kind stays hidden for 30 days). Two lines of findings at most in the body, the board's own finding included. One finding of each kind at most, the ones to act on first: a task added and let go again and again (`comesBack`), a category with four or more tasks waiting three weeks and none done in that time (`waiting`, once `backlog`; a mute of the old name carries over), a category with more than twelve open tasks (`split`), tasks in no category or four or more left in "Other" (`loose`, the one kind that asks: it names the oldest such task in `taskId`, for the body's button that gives it a category; every other kind is a statement), categories that only ever held the one task open in them (`merge`), the category whose tasks were dropped most in 60 days (`mostDropped`) and the one with the most done in 30 (`mostDone`). Silas reads the same with `todo.review`.
- **Today's trail** (the portal's page only): one dot per block, the minutes focused and the tasks done. "Done for today" closes the day; starting another block opens it again.
- **The shopping list** (`server/shopping.ts`, `ui/shopping.tsx`): things to buy, never tasks. A section under the tasks with one add field ("milk, eggs x2", `parseShopAdd()` in `quick.ts`), a line per thing with its tick box and how many, Remove under "⋯", and a Bought fold (the last 20) with Put back. Adding a name already open (any case or spacing) adds to its quantity. Nothing the tasks feed reads `todo_shopping`: not the board, the rotation, the timer, patterns, the review, the history, the insights or the daily line.
- **A room's photo** (ADR-0057, #1099; `server/photo.ts`, `room-photos.ts`, `suggestions.ts`): the widget's Photo to list and a photo sent to the bot take one path.
  - **Kept first.** The photo is kept in the data home under To-do's blobs (`<home>\blobs\todo\`), with a row: its room, the owner day, its size and type. It stays until the owner deletes it (`todo.removeRoomPhoto`). It is kept whether or not Claude can be asked: a cap or a missing key costs the list, never the photo. The same bytes twice are one photo. It is never written to an export or a portal folder; the backups seal it like every blob.
  - **The room comes from the owner's words, never the picture:** the caption is matched against the room names, whole words in any case, the longest name first, and the widget has a room pick. A name that is not a room is refused, never made. A removed room's photos stay, in no room.
  - **One capped call.** Claude (Haiku, through core's AI service) gets the photo once, the area names and the owner's question, and nothing else. Its answer is stored as the photo's list: up to three tips and three to six tasks, each with a number it keeps for the list's whole life (a dropped number is never given again). Nothing in it is on the to-do list.
  - **Worked out by talking.** Silas reads the open list (`todo.suggestion`), changes it (`todo.suggestionEdit`: drop, change, add, the room, or put it away) and adds it (`todo.suggestionAdd`) only when the owner says to. None of the three calls Claude. The open list is the newest one changed in the last 24 hours, while it is neither added nor put away; an older one is reached only by its own buttons.
  - **Photos keeps its own copy** of a photo sent to the bot (ADR-0041). Deleting one copy does not delete the other.
- **Patterns and notes** (`server/patterns.ts`, `insights.ts`, `notes.ts`): see below.

## Actions

Reads (Silas's tools, `auto`): `todo.board` (the whole board: every open task with its day, the ones done today, what next), `todo.days` (one day or up to 14 in a row, and the Backlog: "what's on Thursday?"), `todo.shopping` (the open lines, oldest first, and the last 20 bought), `todo.shopPrices` (each open line's cheapest store and price from Deals, the stores to buy at and the look-ups left today; `available: false` when Deals is off), `todo.next` (the running block and up to three picks from today's list), `todo.areas`, `todo.history` (the past tasks, done and dropped, newest first, with the counts and the counts per area), `todo.rooms` (each room with its numbers, `quiet`, and its open tasks; `room` answers one: "what's left in Example Room?"), `todo.patterns` (`days`, 7 to 90), `todo.review` (the look over the list: its findings and the counts per category), `todo.notes`, `todo.suggestion` (a photo's list by id, or the open one; null when none), `todo.roomPhotos` (the kept photos, newest first, never their bytes: `room` for one room, null for those in no room, left out for all; each with the summary of the newest list made of it), and `todo.insights` (the last "what am I missing", the widget only). `todo.roomPhoto` answers one photo's bytes, base64, to the widget only.

Writes (Silas's tools, `ask` until the owner says otherwise):

- Tasks: `todo.add` and `todo.addMany` (with a `day`, null for the Backlog, else today; `addMany` with the photo `suggestion` they came from; a title an open task already has, in any case or spacing, adds nothing: `add` answers that task with `already: true`, `addMany` lists them in `already`, and `/todo add` and a photo's list say it is already on the list, naming it), `todo.update` (its `day` too), `todo.done` (by id or title; ends its block; a repeating chore's next one is planned `repeatDays` after), `todo.reopen` (a task whose day has gone by comes back on today), `todo.plan` (move to a day, tomorrow by default, or the Backlog; the old name `todo.snooze` still answers, and its old `until` is not read), `todo.settle` (`keep` or `backlog` every carried task, or the ones named), `todo.skip` ("Not now": last in today's order), `todo.remove`.
- Areas: `todo.setArea` (make, rename, recolour, its block length), `todo.removeArea` (its tasks stay, in no area).
- Rooms: `todo.setRooms` (`ask`; the whole list in order: a known name keeps its id and tasks, a new one is added, one left out is removed and its tasks stay in no room, a name twice is one room), `todo.renameRoom`. A task's `room` on `todo.add`, `todo.addMany` (one room for all of them) and `todo.update`, by name (case and spacing ignored) or id; null takes it out. A repeating chore's next one and Shrink's steps keep the room.
- Timers: `todo.start` (by id, on any day or in the Backlog, which it does not move; by title, added on today if no open task has it; else the first pick from today's list), `todo.takeBreak`, `todo.pause` and `todo.resume`, `todo.stop` (`done`, `switched` or `stopped`), `todo.extend`, `todo.closeDay` (answers the day's line), `todo.setSettings` (block, break, chime, day cap). `todo.setLanes` is gone with today's lanes (ADR-0055).
- Notes: `todo.remember`, `todo.forget`.
- A photo's list and the room photos: `todo.suggestionEdit` (by id or the open list: `drop` by number, `change` a number's title or minutes, `add` the next numbers, up to 12 in all, an area only if it exists; `room` sets the list's room and its photo's; `discard` puts it away; a number the list doesn't have, or a list added or put away, is refused), `todo.suggestionAdd` (an optional `drop` first, then what is left, in the photo's room, on `day` or today, null the Backlog, source `photo`; asked again it adds nothing and says so), `todo.placeRoomPhoto` (another room, or null; the photo's list not added yet goes with it) and `todo.removeRoomPhoto` (`ask`, `risk: 'delete'`: the picture and its row for good; the lists made of it stay, without their photo).
- The shopping list: `todo.shopAdd` (1 to 30 things, each a name with an optional quantity and note; `via: "widget"` from the body, else the line is Silas's), `todo.shopBought` (by id or name; `bought: false` puts it back), `todo.shopRemove` (`ask`, takes a line off without buying it), both answering `left`, the lines still to buy after the change, so Silas never guesses the list is clear (#1065), `todo.shopLookUp` (`deals.findMany` for the lines with no fresh price, within today's budget; answers its note) and `todo.shopToAmazon` (`amazon.basketAdd` for the lines cheapest on Amazon, with their quantities; answers what went in, what matched nothing and the cart link the owner confirms on Amazon). The last two reach the other portals' `ask` writes, which core runs only in a chain the owner started (a press in the body or a Telegram button), so they are the widget's and the bot's only (`tool: false`): Silas reads `todo.shopPrices` and calls `deals.findMany` and `amazon.basketAdd` itself, each asking first.

The widget only (`tool: false`): `todo.muteFinding` (30 days), and the three that call Claude, within the home's caps: `todo.fromPhoto` (with an optional `room`; the photo is kept first, and a refusal from the call still reaches the widget), `todo.shrink` (any open task; Claude's steps first, then the steps added in the task's area and on its day or in the Backlog, and the task deleted, in one batch) and `todo.askInsights`.

Tasks added through an action are recorded with the source `widget`; the bot's are `telegram` and a photo's `photo`.

## Events

- `todo.updated` (retained): `{ at }`, whenever the list, the areas, a timer or the shopping list change, for the widget.
- Named events (ADR-0026), not retained, ids and times only:
  - `todo.added`: `{ taskId, areaId, at }`, a task added (a repeating chore's next one too).
  - `todo.taskDone`: `{ taskId, areaId, roomId, at }`, a task marked done, with its room (it ends that room's `todo.quietRoom`).
  - `todo.timerStarted`: `{ sessionId, kind, minutes, endsAt }`, a block (`work`) or a break started.
  - `todo.timeUp`: `{ sessionId, kind, at }`, once when a running block's time runs out.
  - `todo.itemBought`: `{ itemId, quantity, at }`, a shopping line ticked bought (once per tick). A named event holds no free text (ADR-0026), so a listener reads the line's name from `todo.shopping` by its id.
  - `todo.timerEnded`: `{ sessionId, kind, outcome, minutes, at }`, a block ended: `done`, `switched`, `stopped`, or `ranLong` when the tick ended it.

## Jobs

`todo.weeklyReview`, Sunday at 18:00: sends the first two list review findings the owner has not muted, as the alert `todo.listReview`. Nothing while that alert is off, or when nothing stands out.

`todo.quietRooms`, daily at 10:00, no AI: starts the nudge `todo.quietRoom` for the quietest room, one room a day at most and each room once per quiet spell (it is named again only after a task was done in it and it went quiet again). The nudge ships off, so core answers "off" and nothing is marked until the owner turns it on.

No job carries tasks over: carry-over is a view of each task's `day` (ADR-0055), so it cannot miss a night when the hub is off and never sends anything.

`todo.tick`, every 30 seconds (quiet, no catch-up). A running block past its end gets its time-up (the alert and the light cue); ten minutes past it, one check-in; past twice its plan (an hour over at most) it ends by itself as `ranLong`. Each step is marked on the block's row first, so nothing sends twice, and a timer survives a restart: it lives in `todo_sessions`, not in memory.

## Alerts

The two timer alerts start on: the owner started the timer, so its end is news they asked for. The weekly look starts off.

- `todo.timeUp`: "Time's up on **sort the mail** (15 min). Done, five more, or stop here?" with Done, +5 min and Stop here; ten minutes later "Still on ...?" once (key `<block id>/over`). A break's says "Break's over." with Start next and Done for today. The key is the block's id.
- `todo.nextUp`: after Done or Stop here on a time-up, the next pick with Start, a break and Done for today. The key is the ended block's id.
- `todo.listReview` (off until `cli alerts on todo.listReview` or the hub's Alerts page): once a week, "**Your list this week**" and one or two findings, sent without a sound, with no buttons. The key is the day it was sent.

Like every alert, each goes at any hour (ADR-0066); past the hourly limit, it goes in the one summary.

## Portal master

- **Knows:** its catalog lines and the daily line, such as "3 done · 5 timed blocks, 1 h 40 min: Home, Admin" (deterministic, from its own tables).
- **Nudges:** `todo.timeUpCue`, a short breath of light when a timer runs out, beside the message; resolved by `todo.timerEnded` for that block. It ships off: `cli` or the hub turns it on, and its light needs the light action at `may: auto`.
- **Nudges:** `todo.quietRoom`, one message naming a room left alone ("**Example Room** has had nothing done in 14 days.", written from To-do's own table by `nudgeText`, never a telling-off); resolved by `todo.taskDone` for that room. It ships off: the owner turns it on with `cli` or the hub.
- **May:** reads auto, writes ask (`todo.setRooms` listed, as it removes the rooms left out). **Learns:** memory, and the outcomes of `todo.timeUpCue` and `todo.quietRoom`.

## Telegram

- `/todo`: today's list. What is on now (the running block "until 14:35", in the owner's time zone) or the next pick, with Start, Just 5 min, Not now and Done; the rest planned for today; the carried ones as one group with **Keep all** and **Backlog all** (`/todo settle keep|backlog`); what is done today; and a **Backlog** button. The words "todo", "to do", "to-do" or "tasks" sent alone answer the same.
- `/todo backlog`: the Backlog, oldest first, each task with its timer length and a start button (`/todo start <id>`).
- `/todo shop`: the shopping list, each line's cheapest store and price when Deals knows one, with a button per line that ticks it bought (`/todo shop got <id>`) and "Look up prices" (`/todo shop lookup`) when some have none. `/todo shop add milk, eggs x2` adds: a comma between things, `x2` or `2x` for how many. "shopping list" sent alone answers the same.
- `/todo add sort the mail 15m #home tomorrow`: quick add (`quick.ts`): the title, a block length, an area (made if it is new) and a day word at the end (today, tomorrow, a weekday, or "backlog"); none is today.
- The buttons' commands, ids only: `/todo start [<id> [<minutes>]]`, `/todo start <quick line>`, `/todo done [<id>]`, `/todo skip <id>`, `/todo stop [done]`, `/todo pause`, `/todo resume`, `/todo more [<n>]`, `/todo break [<n>]`, `/todo close`, `/todo settle keep|backlog`, `/todo backlog`, `/todo addphoto <suggestion id> [go]`, `/todo photoroom <photo id> <n> <check>` (the owner's nth room, refused unless its id still ends in the check's four characters: two ids don't fit a button's 64 bytes). Every older button's command still answers.
- **A photo** whose caption starts with "todo", "to do", "to-do" or "tasks" (the rest is the question), or holds "todo", "to-do" or "to do list" as whole words anywhere (the whole caption is the question; "what to do about this?" is not To-do's). It is kept with the room the caption names, and Claude reads it once, capped. The reply says so first ("**Example Room** · photo kept."), then the numbered tasks, then the tips, then that nothing is added yet and what to say. The list comes before the tips because chat memory keeps a reply's first 500 characters, and Silas works from it. "Add these" and "Start the first one" add the list as it then stands, in the photo's room, through the same code as `todo.suggestionAdd`. Rooms set up and none named: "Which room is this?" with a button per room. A cap or a missing key: the photo is kept and the reply says why there is no list.

## Data

In core's database only (ADR-0013), and a room's photos in To-do's blobs; nothing is exported unless the owner sets a folder. Tables, each `general` unless it says otherwise:

- `todo_areas`: the areas (name, colour, block length).
- `todo_rooms`: the owner's rooms (name, order, when it was set up, and when `todo.quietRoom` last named it). A task's room is `todo_tasks.room_id`.
- `todo_tasks`: the tasks, open, done and dropped, each with the `day` it is planned for (null: the Backlog) and the day of its last "Not now". The days migration (ADR-0055) put a stuck task in the Backlog, a resting one on its day and every other open one on the day before it was added, so it showed as carried once.
- `todo_sessions`: every timed block, work or break, kept after its task is deleted: it is what patterns read.
- `todo_days`: one row per day the owner closed out ("Done for today").
- `todo_settings`: the timer's defaults and the muted finding kinds (one row).
- `todo_suggestions`: a photo's list: what Claude made of it, then the owner's changes, with its photo, its room, the next number, and when it was added or put away. A task stored before numbers were kept reads back numbered by its place.
- `todo_room_photos` (class `media`): one row per kept photo (`blob_id` unique, its room or none, the owner day, type, size and bytes, `widget` or `telegram`); the picture is a blob under `<home>\blobs\todo\`.
- `todo_insights`: the "what am I missing" read-outs.
- `todo_shopping`: the shopping list's lines (name, quantity, note, `open`, `bought` or `removed`, where it was added, when bought).
- `todo_notes`: notes on how the owner works. They move to core's memory once #150 gives a portal an API to write to it.

**Prices** are never kept here: `server/prices.ts` reads them from Deals (`deals.compare`, in `uses`) each time, with To-do's own schemas, and `deals.huntDone` (in `listens`) only sends `todo.updated`, so the section reads them again when a look-up ends.

**Ordered on Amazon** (#1019): `amazon.ordered` (in `listens`) carries an order's id and counts only. The listener reads that order through `amazon.order` (in `uses`) and ticks each open shopping line whose name is the words a product the cart sent was asked for, as `todo.shopBought` does by name; a line already ticked stays as it is, so the same order never ticks twice.

Nothing to connect: an empty home is ready.
