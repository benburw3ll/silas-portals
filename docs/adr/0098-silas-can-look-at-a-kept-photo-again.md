# 0098. Silas can look at a kept photo again, and a room photo's list covers the room's usual jobs

- Status: Accepted 2026-12-30 (the owner asked for both: a fuller list from a room's photo, and a way for Silas to look at a photo again and add to the list without starting over); amended in part by [0099](0099-a-room-photos-list-comes-five-at-a-time.md) (decision 7: five tasks at a time, with a deep clean after the usual jobs; the button set aside under "Alternatives considered" is built beside the look)
- Date: 2026-12-30
- Deciders: the owner (asked for it after using the photo list and finding Silas could not look back); drafted by Claude, with the calls below made while building #1509 and #1510
- Amends: [0057](0057-todo-keeps-room-photos.md) (decision 3: the model, the number of tasks and what is sent; decision 4 and the consequence "Silas cannot answer a new question about the picture itself in a later turn") and [0059](0059-outside-content-is-data.md) (one more way outside content reaches a turn: a picture in a tool's result)

## Context

A room's photo sent to To-do becomes a list (ADR-0057). Two things went wrong in use.

**The list was thin.** The one capped call ran on Haiku and asked for "3 to 6" tasks, each "one visible action". For a photo of a room it named the loose things lying around and stopped. It never asked what kind of room it was looking at, so the jobs a room of that kind always has were missing: for a kitchen, the dishes, the sink, the counters, the stove and the floor. The room the owner had named in the caption was matched in code and never sent with the photo.

**Silas could not look again.** Days later the owner asked Silas to look at the photo again and find more to do. The photo was there (`todo_room_photos`, `ctx.blobs`), but nothing could put it in front of the model:

- `todo.roomPhoto` answers the bytes to the widget only (`tool: false`), and ADR-0057 decided "Silas does not see the photo again".
- A tool's result reaches Claude as JSON text, cut to 8,000 characters (`assistant/tool-result.ts`).
- Core refuses `ctx.ai` inside a tool call (#138), so a tool cannot read the photo with Claude itself.
- Chat memory keeps a message's words, never its picture.

Photos (Files) has the same gap for every photo sent to the bot: `photos.image` is the widget's.

What was already in place: the Messages API takes an image inside a tool's result, the AI service's reservation already counts images in tool results (`imagesIn`, `IMAGE_RESERVE_TOKENS`), and a photo sent with a message already goes to the model inside the outside wrapper and makes the turn hold its changes (ADR-0059).

## Decision

1. **An action can hand Silas one picture to look at.** An action whose output has a top-level `lookPhoto` (`{ type, data }`, the SDK's `LookPhoto`: a JPEG, PNG, GIF or WebP, base64) gets it put in front of Claude. The tool loop takes the bytes out of the JSON, leaves a note in their place (`LOOK_PHOTO_NOTES`), and sends the picture as an image block inside the same tool result, between the halves of the photo's outside wrapper. The bytes come from the action only: core fetches nothing. Outside a turn of Silas's the field is plain data.
2. **A picture is outside content.** Once one has been shown, the turn holds every change for the owner's Run, exactly as a photo sent with the message does, and the chat's next ten minutes follow ADR-0061. Reads still run.
3. **Media consent decides, in code.** The picture goes only while the owner lets `media` reach the AI and the turn's door (#112). Otherwise the note says it was kept back and nothing is sent. This check is core's own and does not depend on a portal's catalog entry; the two tools below are also listed in their portal's `media` entry, so they are not offered at all while media is kept back.
4. **Limits.** A picture over 5 MiB once encoded, or not one of the four types, becomes a note and is not sent. The two tools refuse earlier, in words, a photo larger than that or longer than 8,000 pixels on a side. One picture per result. The AI service reserves `IMAGE_RESERVE_TOKENS` for it against the caps before each call, as for any image.
5. **Two read tools, neither calls AI.**
   - `todo.lookAtRoomPhoto { id?, room? }`: a kept room photo by its id, else a room's newest, else the newest of all. With the picture: its room and day, `made` (the tasks of every list made from it) and `open` (the open tasks in its room), so Silas offers only what is missing.
   - `photos.look { id? }`: one kept photo from Files by its id, else the newest photo. Never a video or a file.
   - #138 holds: each returns data. The reading is done by the model that is already answering the turn.
6. **Adding after a look resets nothing.** Silas adds what he found with `todo.addMany` in that room. It waits for Run (decision 2). The tasks already on the list are not touched, and a title an open task already has is not added twice, as before.
7. **The photo's own list is fuller** (amends 0057, decision 3):
   - The prompt has the model name the kind of space first, then build the list in two passes: what is out of place, then the usual jobs of that kind of space for each fixture or surface the photo shows. It lists those jobs for a kitchen, bathroom, bedroom, living room, office, and laundry, entry, garage or car.
   - Up to 10 tasks (`MAX_PHOTO_TASKS`), the first still a win of 5 to 10 minutes. A list being worked out holds up to 16 (`MAX_SUGGESTED_TASKS`), so the owner's own additions still fit.
   - The room the owner named is sent with the photo, as data. The room is still never read from the picture (0057, decision 2).
   - The call runs on Sonnet (`PHOTO_MODEL`). Every other To-do call stays on Haiku.

## Consequences

- "Look at that photo again and find more" works, for a room photo and for any photo sent to the bot, days later. ADR-0057's consequence that the owner must send the photo again no longer holds.
- A kept picture of the owner's home can go to the AI again, on the owner's ask, through the capped service. It goes nowhere else, and never while media is kept from the AI.
- A look costs a turn of Silas's own model with one image in it. The image stays in that turn's later rounds and is not kept in chat memory.
- Every change in a turn that looked waits for Run. That is one press more than a typed "add vacuum the floor", and it is the same rule as for a photo sent with the message.
- A photo's list costs more: one Sonnet call in place of one Haiku call, about a cent a photo where it was a fraction of a cent (the model runs at low effort, with a limit that leaves room for its thinking). The caps are untouched, and the call is reserved against them as before.
- A longer list is more to read. The first task is still the easiest, and the list is still the owner's to cut ("drop 6 to 9").
- Any portal can now hand Silas a picture by adding `lookPhoto` to an action's output. Review should ask of each new one what ADR-0059 asks: whose picture it is, and that its class is `media`.

## Alternatives considered

- **A To-do tool that re-reads the photo with its own Claude call.** It would keep the reading on a cheap model. But core refuses `ctx.ai` inside a tool call (#138), for the reason that still holds: a tool's cost would hide inside a turn.
- **A "Look again" button under the photo's list**, running To-do's own capped call from the bot's command. It needs no core change. But the owner asked in words, days later, with a question of their own; a button answers one fixed question, and only while its message is on screen.
- **Ask the owner to send the photo again.** This is what ADR-0057 left. It is what the owner ran into.
- **Keep the picture in chat memory.** It would cost an image on every later turn of the chat and put pictures in a table that holds words.
- **Sort rooms' jobs in code, with a fixed list per room kind and the model only naming the kind.** Predictable, but it would list a shower for a bathroom photo that shows only a sink. The model sees which fixtures are in the picture.
- **Raise the photo call to Opus.** The best reader, at about twice Sonnet's price. Sonnet with the new prompt is the smaller step; `PHOTO_MODEL` is one line if it is not enough.
