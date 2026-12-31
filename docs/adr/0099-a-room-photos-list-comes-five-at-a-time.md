# 0099. A room photo's list comes five at a time, and "Ready for next 5?" reads the photo again

- Status: Accepted 2026-12-30 (the owner asked for it: deep-cleaning jobs in a photo's list, a "Ready for next 5?" button that still works on an old message, and a typed phrase as the backup)
- Date: 2026-12-30
- Deciders: the owner (asked for it after working through a photo's list); drafted by Claude, with the calls below made while building #1512
- Amends: [0098](0098-silas-can-look-at-a-kept-photo-again.md) (decision 7: how many tasks a reading gives, and what the prompt works down; the alternative it set aside, a button under the photo's list, is built here beside the look) and [0057](0057-todo-keeps-room-photos.md) (decision 3: a kept photo is read by To-do's own call more than once, each time on the owner's ask)

## Context

A room's photo sent to To-do becomes a list (ADR-0057), and since ADR-0098 that list covers what is out of place and the room's usual jobs, up to ten tasks. The owner worked through one and asked for three things:

- **Deep cleaning.** The list stopped at the usual jobs. Nothing in it said to clean inside the microwave or descale a tap.
- **The next five, on a button.** A short list is easier to start than a long one. Once it is done, the owner wants the five after it without sending the photo again, from a button that still answers after many later messages.
- **A phrase as the backup,** such as "next five from the garage photo to do list", for when the button is far up the chat.

What was already in place:

- The photo is kept (`todo_room_photos`, `ctx.blobs`) with its room, and every list made from it is a `todo_suggestions` row that names it.
- A button carries a command, and every old button's command still answers (`packages/sdk/src/command.ts`). A command runs outside a turn of Silas's, so it may call `ctx.ai`; core refuses that only inside a tool call (#138).
- A command's `claim` may read the database, so it can tell a room's name from any other word.
- Silas can look at a kept photo himself (`todo.lookAtRoomPhoto`, ADR-0098). That costs a turn of his own model with a picture in it, and what he adds waits for Run.

## Decision

1. **A reading gives at most five tasks** (`MAX_PHOTO_TASKS`, was ten). The first is still the easiest win. With them Claude gives one line on what would come after (`later`), which the bot's reply shows once as "After these: …". The line is never stored.
2. **The prompt works down three steps, in order:** what is out of place, the usual jobs of that kind of space, then a deep clean. It lists the deep-clean jobs for a kitchen, bathroom, bedroom, living room, office, and laundry, entry, garage or car, as it lists the usual jobs, and takes only those whose fixture the photo shows. It gives the first five that nothing already made covers, never pads, and gives fewer or none when less is worth doing.
3. **`/todo next <photo id>` reads the kept photo again,** in one capped call on the same model and request as the first reading (Sonnet, low effort). With the photo go the area names, the photo's room, and every task already made from it, as data: the tasks of each list made from the photo, then every task put in its room since the photo was kept, whatever became of it (`madeFrom`). A title Claude repeats is dropped in code.
4. **Its answer is the photo's next list,** stored as a new `todo_suggestions` row for the same photo and shown numbered with **Add these** and **Start the first one**, like the first. Nothing is added before the owner's press (ADR-0057, decision 5). A later round keeps no tips.
5. **The button is "Ready for next 5?".** It is under "Added N tasks" and "Those are on your list already.", and under "Done" when the task just finished was the last open photo task in its room and that room has a kept photo. Its command carries the photo's id, so a press on an old message reads that photo, however much was said since.
6. **A press costs a call only when there is something new to make.**
   - While the photo's newest list still waits (not added, not put away), the press answers that list again with no call. A third button, **Skip these, next 5**, reads on past it: the waiting list is put away once that read has worked, and its tasks count as made.
   - Two presses at once share one call (kept in memory, per photo).
7. **Typed, To-do claims the ask itself.** A whole message shaped like it is claimed: an opener or none ("ok", "I'm ready for", "give me"), then "next 5", "another five" or "5 more", then only words for the photo or its list, task words beside them, and a room's name.
   - A room named picks that room's newest photo. None named picks the newest of all, only while a photo is kept, and only when the message says "photo" or adds nothing ("next 5 please"). "Next 5 tasks" could mean the to-do list, so it is Silas's.
   - One or two words no room has, beside a word for the photo ("the garage photo" when no room is called Garage), pick the newest photo whose own stored summary holds them. No AI is asked: the summary is the one kept with the photo's list.
   - A new photo whose caption is the ask is a new room photo: it is kept and read fresh, never passed over for an older one.
   - A message that names anything else ("next 5 on my list", "next 5 meetings") is left to Silas. The pattern is checked before the database is read, so a plain message costs one match.
8. **Silas stays the way in for every other wording.** `todo.lookAtRoomPhoto` now tells him to offer five at a time in the same order. Its `made` is the same list as point 3's.
9. **One plain line** answers when nothing is left ("That is everything I can see in this photo. Send a new one for a fresh list."), when the photo is gone, when no photo is kept, and when a cap or a missing key stops the call (the service's own words, with the button to try again).

## Consequences

- The first list is shorter than ADR-0098's: five tasks to read, and the rest one press away. A few presses reach the deep clean.
- Each read costs about a cent, the same as the first reading, reserved against the caps like every call. It happens only on the owner's own press or message. The caps are untouched.
- A kept picture of the owner's home goes to the AI again on each such press, through the capped service, and never while the owner keeps `media` from the AI: the service refuses a portal's call that a consent cell blocks, with no code here.
- The photo does not change, the room does. Claude sees the room as it was and is told what has been made since, so it can offer a job the owner did without adding it. "Skip these" and a new photo are the two ways past that.
- The next list is the open list, so the body's "From your photo" panel shows it too, and Silas's list tools work on it.
- To-do's `claim` now runs one pattern on every plain message and reads the rooms only on a match.
- The button under "Done" is on a reply to the owner's own press. Nothing here talks first, and nothing is scheduled.

## Alternatives considered

- **Read once for fifteen tasks, store them, and deal five at a time with no further call.** A press would cost nothing. But it needs a stored queue and a migration, the queue would not know what the owner added by hand or through Silas in between, and a long single list was where the model thinned out. It can still be built later behind the same button.
- **Add the next five straight to the list on the press.** One press fewer. But the owner would not have seen them, and ADR-0057 keeps a photo's tasks off the list until the owner says so.
- **Leave the phrase to Silas.** It works through `todo.lookAtRoomPhoto` already. It costs a turn of Silas's own model with a picture in it, waits for Run, and depends on the router picking To-do. A claim answers the same way every time, with To-do's one call.
- **Keep ten tasks and only add the button.** The owner asked for five at a time.
- **A button in the widget.** Not asked for: Telegram is the phone's door, and the body already shows the open list.
