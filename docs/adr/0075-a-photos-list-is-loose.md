# 0075. Rooms have their own view, and a photo's list is loose until the owner places it

- Status: Accepted (2026-11-27: the owner's finding on the installed app, with the calls left to the builder)
- Date: 2026-11-27
- Deciders: Benny (owner: found rooms and photos tangled in one fold, and asked for rooms to be their own thing and for a photo's list to be dragged where it belongs, with nothing kept unless it is moved); drafted by Claude from that finding and the code as built
- Amends: [0055](0055-todo-plans-by-the-day-with-a-backlog.md), point 8 (where rooms are set up and shown), and [0057](0057-todo-keeps-room-photos.md), decisions 2 to 6 (the widget's photo step)

## Context

[0055](0055-todo-plans-by-the-day-with-a-backlog.md) made a room a property of a task, and [0057](0057-todo-keeps-room-photos.md) kept a room's photo with its room and let its list be worked out by talking before anything was added. In the body both lived in one fold under the list, "Rooms and photos": every room carried its own "Photo to list" button, and a photo's list was added whole, into the photo's room.

What the owner saw on 2026-11-27: the fold read as two things tangled together. Rooms should be their own thing. A photo should be one step that breaks a picture down into a list, and each item should go where the owner drags it; what is not moved should not stay anywhere.

What is true in the code: a photo's list was already never on the to-do list until the owner's OK (0057, decision 5), and tasks could already be dragged between days and the Backlog. `todo.suggestionAdd` could only add every task left, on one day, in the photo's room.

## Decision

1. **Two views.** To-do's body has a List view and a Rooms view, switched at its top. Rooms are set up and shown in the Rooms view: each room with its open tasks, its kept photos and its own adds; the tasks in no room and the photos in no room each sit in one group there. The List view has no rooms fold. Amends point 8 of 0055, which decided what a room is; that stays.
2. **Photo to list is one step, tied to no room.** One button in the List view takes a photo. The body names no room and asks for none: the photo is kept in no room and can be placed from the Rooms view. Amends decision 2 of 0057 for the widget. In Telegram the room still comes from the owner's words, and the reply still asks which room when none is named.
3. **Its list is loose.** The open list shows in the List view as its own panel. Nothing in it is a task. Each row is placed by a drag or from its own menu, which can do everything a drag can: onto today, a day, the Backlog, or a room. A row placed on a day or the Backlog becomes a task there, in the list's own room if it has one. A row placed on a room becomes a task in that room in the Backlog: a room says where, not when.
4. **Nothing stays unless it is moved.** "Add all to today", "All to the Backlog" and "Discard the rest" settle what is left. Discard puts the list away; the photo stays kept (0057, decision 1). A list left alone is no longer offered after 24 hours, as before. When its last row is placed or dropped, the list closes by itself.
5. **Still only the owner's OK.** A row lands on the to-do list by the owner's drag, menu pick or press, or by Silas when the owner's own message says so. `todo.suggestionAdd` gains two optional inputs: `only` (the numbers to add; the rest keep waiting, and a number that was added is never given to another task) and `room` (the room they go in, or none, instead of the list's own). Old callers are unchanged. Amends decisions 3 to 5 of 0057.
6. **One list, both doors.** The panel shows the same stored list whether the body or Telegram started it. Amends decision 6 of 0057, where the fold did this.

## Consequences

- A room no longer has a "Photo to list" button. A photo taken in the body has no room until the owner gives it one.
- "Anywhere in the app" is inside To-do: a row cannot be dropped on another portal. The owner's calendar is a day in To-do, since no calendar portal exists; a real calendar is an idea on the board, not work.
- The Telegram flow keeps its words and its room question. If the two doors should match, that is a later change.

## Alternatives considered

- **A room drop puts the task on today** (0055's rule for a new task). Not taken: dropping twelve rows on rooms would flood today, and filing by room is not a plan to do it today.
- **A new action for placing one row.** Not taken: two optional inputs on `todo.suggestionAdd` do it, and Silas keeps one tool for adding from a photo's list.
- **A portal of their own for rooms.** Not taken: a room is a property of a task (0055), so its view belongs in To-do.
