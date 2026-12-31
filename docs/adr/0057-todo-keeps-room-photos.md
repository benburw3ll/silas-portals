# 0057. A room's photo is kept with its room, and its list is worked out by talking

- Status: Accepted; amended in part by [0075](0075-a-photos-list-is-loose.md) (decisions 2 to 6: the widget's photo step), and by [0098](0098-silas-can-look-at-a-kept-photo-again.md) (decision 3: the model, the tasks and what is sent; decision 4: Silas can look at the photo again), and by [0099](0099-a-room-photos-list-comes-five-at-a-time.md) (decision 3: five tasks at a time, and "Ready for next 5?" reads the kept photo again)
- Date: 2026-11-22
- Deciders: Benny (owner: asked for a room's photo to become a list worked out with Silas, kept and mapped to its room); the calls below were made by Claude while building #1099 and are named in its pull request
- Extends: [0055](0055-todo-plans-by-the-day-with-a-backlog.md) (point 8, rooms). Changes a promise: To-do's "the photo is never kept".

## Context

The owner wants to send a photo of a room with words like "for my to-do, this is the office right now, suggest a list", then work the list out with Silas before anything is added, and have each photo kept with its room so the room has a history (#1099, outcome O32).

What is true today:

- `plugins/todo/server/photo.ts` makes one capped Claude call on a photo and keeps the reply in `todo_suggestions`. The photo is thrown away, and To-do's README and design doc promise that.
- The list is fixed: Telegram's buttons add all of it, the widget's fold adds the ticked ones. The two doors share the call but not the steps after it.
- A photo is To-do's only when its caption starts with "todo", "to do", "to-do" or "tasks". The owner's own wording ("for my todo …") does not, so that photo goes to Silas, who sees it for one turn and has no tool that could keep it.
- Core refuses `ctx.ai` inside a tool call (#138), so Silas cannot call a tool that reads a photo with Claude.
- A portal command's reply joins the chat as a note, and a message that names no portal follows the portal that last sent something, for ten minutes (`assistant/select.ts`, #208, #1116). Room names are To-do's `terms`.
- Photos keeps a copy of every photo sent to the bot (ADR-0041), which the owner views and cleans up in its gallery. Rooms are #1097's.

## Decision

1. **To-do keeps its own copy.** A room photo is stored with `ctx.blobs` under To-do (`<home>\blobs\todo\`), with a row in `todo_room_photos`: its room (or none), the owner day, its size and one line on what it showed. It is never written to an export or portal folder. The backups seal it like every blob (ADR-0021). It is kept whether or not Claude could be asked: a cap or a missing key costs the list, never the photo.
2. **The room comes from the owner's words, never from the picture.** The caption is matched against the owner's room names, whole words, the longest name first; the widget has a room pick. When rooms are set up and none is named, the reply asks which, with a button per room, and "it's the office" in a later message does the same through Silas. A name that is not a room is never made into one (ADR-0055, point 8). With no rooms set up the photo is kept in no room.
3. **One capped call, as before, then a list that waits.** The same Haiku call through `ctx.ai` sends what it sent before: the photo, the area names and the owner's question. Its answer is stored as the photo's list. Each task has a number that it keeps for the list's whole life (ADR-0050's rule for a plan: a number taken out is never given to another task). Nothing in it is on the to-do list.
4. **Worked out by talking, with tools that call no AI.** The follow-up messages are ordinary turns of Silas's. Three tools do the work and none calls Claude, so #138 holds: `todo.suggestion` reads the open list, `todo.suggestionEdit` drops, changes and adds tasks, sets the room or puts the list away, and `todo.suggestionAdd` adds what is left to the to-do list, in the photo's room. Silas does not see the photo again; he works from the stored list and the owner's words.
5. **Only the owner's OK adds.** Tasks land on the list by `todo.suggestionAdd`, which Silas calls only when the owner's own message says so, or by the owner's press on "Add these" (Telegram) or the widget's button. The open list is the newest one changed in the last 24 hours, while it is neither added nor put away; an older one is reached only by its own buttons. After that it is simply no longer offered. Nothing is sent about it.
6. **One path.** The widget's fold and the bot run the same function and work on the same stored list: a list started in Telegram shows in the fold, and the other way round. `todo.fromPhoto` keeps its name and gains `room`. `todo.addMany`'s `suggestion` field still works for old buttons.
7. **The room's photos.** `todo.roomPhotos` lists them newest first without their bytes, for Silas and the widget; `todo.roomPhoto` answers one picture to the widget only (never a tool, never automatable). `Room` gains `photos` and `lastPhotoDay`. `todo.placeRoomPhoto` moves one to another room, and `todo.removeRoomPhoto` deletes one for good (`risk: 'delete'`, `may: ask`). A removed room's photos stay, in no room, as its tasks do.
8. **A wider claim, still by keyword.** A photo is To-do's when its caption starts with one of the four words as before, or holds "todo", "to-do" or "to do list" as whole words anywhere. "to do" alone inside a sentence is not enough ("what to do about this?").
9. **The promise now reads:** room photos are kept in the data home until the owner deletes them; they go to Claude once, for the list, through the capped AI service; logs hold ids, counts and cost, never a caption, a room's name or bytes; events carry no photo. Under ADR-0022's grid a room photo is the `media` class; the catalog has no class field to set until #106.

## Consequences

- A room has a history the owner can look back at, and "when did I last photograph the office?" has an answer.
- A photo sent to the bot is now stored twice: Photos' copy (ADR-0041) and To-do's. Deleting one does not delete the other, and each portal's README says so. The data home and its backups grow by each photo, at most 3.5 MB; nothing deletes a photo but the owner.
- Pictures of the owner's home now sit in the data home. They are covered by what covers the rest of it: the Windows account, and encryption in the backups. The blobs folder itself is not encrypted at rest, as for Photos and Physique.
- On the desktop prompt every change waits for Save (ADR-0049), so a change to a photo's list is held there like any other; the widget's fold changes it directly. Telegram runs it at once.
- A message that both changes the list and adds it makes two changes, so in Telegram the add waits as a plan with Save (ADR-0050, decision 11). "Add all but the third" is one call.
- Silas cannot answer a new question about the picture itself in a later turn. The owner sends the photo again with the question.

## Alternatives considered

- **Link to the Photos portal's copy.** No second copy on disk. But the room's history would depend on another portal being on and on the owner never tidying its gallery; a widget photo never reaches Photos; and matching To-do's claim to Photos' row needs a new contract between them for one id.
- **Silas reads the photo himself and calls a tool to keep it.** It fits the owner's wording with no claim. But a tool call has no way to receive the turn's photo, so core would need a new path that hands a door's photo to a portal on the model's say-so, and the vision call would run on Silas's model instead of the cheap one.
- **Keep the list only in the conversation.** No stored list and no edit tool: Silas reads the list back from chat memory and calls `todo.addMany`. But chat memory keeps a reply's first 500 characters, the Telegram button and the widget could not show the changed list, and nothing could be tested without the model.
- **Renumber the list after a drop.** It reads tidier, but "the third one" would change meaning between two messages.
- **Guess the room from the picture.** One more thing sent to and trusted from the model, for a name the owner can say in a word.
- **Ask which room before making the list.** One message more before anything useful comes back, and the photo's bytes would have to be read back for a later call. The list does not depend on the room; only where its tasks go does.
- **Delete photos after a while, or cap them per room.** The list would change by itself, which To-do refuses everywhere else.
