# 0055. To-do plans by the day, with a Backlog

- Status: Accepted; amended in part by [0075](0075-a-photos-list-is-loose.md) (point 8: where rooms are set up and shown)
- Date: 2026-11-22
- Deciders: Benny (owner), drafted by Claude

## Context

The owner wants To-do to answer three things plainly: what is on today, what is on each day of the week, and what they keep putting off (a Backlog, each task with a short timer so starting one feels small). Unchecked tasks should carry over to the next day by a calm step: keep it, put it in the Backlog, or cancel it, without the screen getting messy (#1094, outcome O32).

To-do already answered "what now" another way (`docs/design/todo.md` section 2 before this ADR): a rotation over "today's lanes" (up to three areas), **Not now** with counters, a **Stuck shelf** for tasks put off on three days (Shrink, Park a week, Drop), and **snooze** (a task resting until a day, `notBefore`). A task had no day it was planned for. Building days and a Backlog on top of that would leave two "todays" and two homes for put-off tasks.

Constraints: no calendar connection; nothing that talks first; nothing changes without the owner's own press or words; no AI at run time; logs hold ids and counts only.

### How planners carry unchecked tasks over

| Way                                  | Seen in                                                              | What it costs                                                                               |
| ------------------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Roll over silently                   | Things (a to-do stays in Today), TeuxDeux, Sunsama's default         | Calm, but today fills with tasks nobody chose again, and nothing ever says "this is stale". |
| An overdue section, in red           | Todoist, TickTick (each with a bulk "reschedule")                    | Honest, but it counts what was missed in the alarm colour: guilt, which To-do refuses.      |
| The day resets; pick again           | Microsoft To Do's My Day (yesterday's tasks come back as suggestion) | Very calm, but an unpicked task quietly leaves the plan: things get lost.                   |
| Migrate by hand                      | The Bullet Journal: each open task is moved on, scheduled or struck  | The choice is the point, but one decision per task every morning is a chore.                |
| Roll over, then archive after N days | Sunsama's auto-archive                                               | Keeps today clean, but the list changes by itself.                                          |

## Decision

**One model: every open task is either on a day or in the Backlog.**

1. **A task has one `day`** (an owner day, or null). Null is the Backlog. There is no third place, no "resting", no shelf. A new task goes on today unless a day or the Backlog is named.
2. **Today's list** is the open tasks whose day is today or earlier, plus the tasks done today (ticked, until the day ends; unticking is the undo). **A day to come** shows the open tasks planned for it. **A past day** shows what was done on it.
3. **Carry-over is a view, not a job.** An open task whose day has passed is `carried`: it shows on today's list, muted, and nowhere else. Nothing is written at midnight and nothing is sent. The owner settles it: **Keep** (it moves to today), **Backlog**, or **Drop**; doing it or starting its timer needs no settling first. Several carried tasks are one compact group with **Keep all** and **Backlog all** (`todo.settle`), never a card each. Cancelling is always one task at a time (`todo.remove`), never in bulk.
4. **The Backlog** is the open tasks with no day, each showing its timer length (`blockMinutes`: the task's, else its category's, else the owner's default of 15) and starting in one press (`todo.start`). A task gets there only by the owner's move. Starting a Backlog task's timer does not move it; done, it shows ticked on the day it was done.
5. **What became of the old pieces:**

   | Before                                          | Now                                                                                                                                                                 |
   | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | The rotation over the pool                      | Kept as the order of "what next": it picks from today's list only, rotating across the areas on it (`todo.next`, `Board.next`).                                     |
   | Today's lanes, `todo.setLanes`                  | Gone. "Today" means the day's list; the action and `Board.lanes`/`lanesBy` are removed, with no successor to alias.                                                 |
   | Not now, `todo.skip`                            | Kept as order only: the task goes last for the rest of today. Its counters (a third Not now rests it, three days makes it stuck) are gone.                          |
   | The Stuck shelf, the `stuck` finding            | The Backlog. Stuck tasks migrate into it. **Shrink** stays, as a move on any open task.                                                                             |
   | Park a week, snooze, `notBefore`, `todo.snooze` | **Move to a day**: `todo.plan` (alias `todo.snooze`), tomorrow by default; `day` on `todo.add` and `todo.update`. A repeat chore's next one is planned for its day. |
   | The list review's `backlog` finding             | Renamed `waiting`, so "Backlog" means one thing.                                                                                                                    |

6. **Migration, nothing lost.** A stuck task goes to the Backlog. A task resting until a day (`notBefore`) is planned for that day. Every other open task was "on the list now": it is given the day before it was created, so it shows on today as carried and the owner settles the old list in one step. Done and dropped tasks and every block are untouched. The migration is plain SQL from the row's own values (no clock), so it runs the same on every home.
7. **Reading it:** `todo.days` answers one day or several in a row with the Backlog (Silas's "what's on Thursday?", the pane's day view, the week page). `/todo` answers today's list and offers the Backlog.
8. **Rooms** (#1097) are a property of a task beside its category, not a replacement: a category is the kind of work and carries the colour; a room is where it is. Rooms are the owner's data, kept in the home and set up once: the owner types the list (or tells Silas), in one sitting (`todo.setRooms`). A name that is not a room is refused on a task, never made, so the list stays the owner's. A room is **quiet** when nothing was done in it for the owner's `roomQuietDays` (14 unless changed), counted from the later of its last done task and the day it was set up; the body and `todo.rooms` say so plainly. The cue for a quiet room (`todo.quietRoom`) is a nudge that ships off: once the owner turns it on, it names one room a day at most, each room once per quiet spell, and ends when a task in that room is done.

## Consequences

- The owner can say the model in a sentence, and every door (body, Telegram, Silas) reads the same `day`.
- Nothing moves by itself, so a task the owner never settles stays carried. The carried group stays compact however many it holds; if it grows in real use, the next step is an offer to Backlog what has been carried for a week, still on the owner's press.
- `todo.setLanes` is removed outright: a stored automation step naming it stops resolving. None ships, and the owner has made none.
- A caller of the alias `todo.snooze` that still passes `until` gets tomorrow: only the name is kept, not the old field.
- The `stuck` finding and `skipDays` are gone, so patterns no longer count put-offs. How long a task has been carried is `today - day`, if a finding ever wants it.
- The pre-existing open tasks show as carried on the first day after the update. That is the settle step doing its job once.

## Alternatives considered

- **Roll over silently.** The calmest to build, but today's list stops meaning "what I chose for today", which is the thing the owner asked for.
- **An overdue section.** Red and counted: against To-do's first rule (nothing is late).
- **Reset the day and suggest yesterday's tasks.** A task the owner does not re-pick disappears from every screen but a suggestions list; for someone who forgets what is out of sight, that loses tasks.
- **Move to the Backlog automatically after N carries.** It keeps today tidy, but it changes the list without the owner's press, which the issue rules out.
- **A nightly job that writes the carry.** A view needs no job, cannot miss a night when the hub is off, and leaves the task's planned day true.
- **A separate "inbox" for tasks with no day.** A third place for open tasks; the Backlog already holds "not on a day".
- **New tasks land in the Backlog.** It would make the Backlog an inbox instead of "what I keep putting off", and capture would need a second step to reach today.
- **Bulk cancel in the settle step.** One press that drops several tasks is the one mistake the step could make expensive.
- **Silas reads the floor plan to set up the rooms.** One AI call under the caps and a confirm step, to save typing a short list once; the plan is a picture of the owner's home that would then pass through the AI service for no lasting gain.
- **Rooms replace categories for home tasks.** Simpler to read, but a task would lose its colour and its category's timer length, and non-home tasks would need a second scheme.
