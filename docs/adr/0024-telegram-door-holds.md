# 0024. The Telegram door holds

- Status: Accepted
- Date: 2026-11-06
- Deciders: Benny, drafted by Claude
- Supersedes: in [ADR-0011](0011-assistant-and-telegram-in-core.md), the poller's stop on a conflict, the one-at-a-time queue, the update kinds and what core keeps
- Records: the Telegram issues of the milestone N1, "Silas answers, every time" (#193, #194, #195, #196)

## Context

Telegram is the everyday door to Silas (ADR-0022). ADR-0011 moved its poller into core. By the end of M8 that door could fall silent in five ways, and the owner had no way to tell from the phone:

- **The poller gave up.** After a 409 conflict it backed off for 5, 10, 20 and 40 seconds, then stopped in a `conflict` state until core restarted. With no token it stopped at once. A second core on the same data home, or a dev core on the live token, caused exactly that.
- **Two cores could run on one data home.** Nothing stopped a second shell, or a hand-started core, from opening the same database and polling the same token.
- **Sends were fire and forget.** A reply that failed to send was gone, after the tools had run and the AI call was paid for.
- **One serial queue, no deadline.** A slow answer held up every command and button behind it; a button spun until its turn came.
- **Some updates got no answer.** Stickers, voice notes, photos and files (even with a caption) and edits were dropped without a word.

`cli doctor` could only see whether a token was stored. It could not see whether the running core was polling, or why not.

## Decision

**The poller never gives up**

- Only a stop of core ends the polling loop. After a failed poll it waits 5, 10, 20 and 40 seconds, then 60 seconds every time (`RETRY_BACKOFF_MS`, `RETRY_CEILING_MS` in `apps/core/src/telegram/service.ts`).
- It says why it is not polling, as one of `TELEGRAM_STATES`: `off`, `starting`, `polling`, `no-token`, `unauthorized`, `conflict`, `rate-limited`, `error` and `stopped`.
  - A 409 sets `conflict` and keeps the normal back-off.
  - A 401 or 404 sets `unauthorized`, and a missing token `no-token`. Both retry every 60 seconds and read the token again, so `cli secrets set telegram.bot-token` is picked up without a restart.
  - A 429 sets `rate-limited`. A `retry_after` longer than the back-off wins, capped at one hour.

**One core per data home**

- Core holds a lock on `<home>/core.lock` for its whole life: an open SQLite write transaction (`BEGIN IMMEDIATE`, no busy wait), held by the operating system. It stores no pid, so a crash frees it and nothing has to judge whether a lock is stale (`apps/core/src/home-lock.ts`).
- Core takes it at start, before the log, the database or Telegram, and lets go at stop. A second core on the same home exits with code 3, before it opens the log, the database or Telegram.
- The command line never takes it, so `cli doctor` and the other commands keep working while core runs.
- The shell treats code 3 like any other exit and starts core again with its usual back-off (up to 30 seconds), so a core waiting on a home that is in use starts once the other one has gone.

**Every update gets an answer**

- The poller asks for `message`, `edited_message` and `callback_query`.
- A message Silas can't read yet gets a short reply saying so, never silence (`apps/core/src/telegram/kinds.ts`):
  - a photo, GIF, video, audio or file: add a caption, and the caption goes to Silas as text;
  - a sticker, voice note, location or anything unknown: type it out instead.
- An edited message with words gets one line saying edits aren't read; other edits, such as a live location moving, get nothing.
- A shared location gets an answer while the sense that reads it is on: [0036](0036-what-silas-may-sense.md), decision 7.
- A message that quotes another one reaches Silas with the quote.
- An update core can't parse is skipped, and the offset still moves past it, so one bad update can't block the ones after it.
- If handling an update fails, the owner gets one plain line saying something went wrong (only in the owner's chat), and polling carries on.

**Sends and turns**

- **A message or photo is resent only when it surely did not land** (`apps/core/src/telegram/send.ts`): a 429 after its `retry_after`, a 503, or a connection that was never made. At most three tries, waiting 1 and then 3 seconds, or longer if `retry_after` says so. Each try has 20 seconds (60 for a photo), and the whole send 60 seconds. Edits and button acknowledgements get one try of up to 30 seconds.
- **Everything else is final:** the other 4xx, 502, 504 and the other 5xx, a try that timed out and a connection lost mid-way. Telegram may already have delivered those, and the same reply twice is worse than one logged as lost. A reply that can't be sent is logged by its size and kind, never its text.
- **A retry never reaches further back than the send.** A failed send never runs a turn, a tool or an AI call again. An alert gets one try, and one retry at least 30 seconds later (longer if `retry_after` says so) when that try surely did not land, unless the alert is older than its expiry by then (`expiryMinutes`, 30 by default; #209, `apps/core/src/alerts/service.ts`). An alert or chat photo that may have landed counts as sent and is never sent again.
- **Two lanes.** Plain text, `/ask`, `/think`, `/reset` and the buttons that carry them go in the turn lane: one at a time, in order. Every other command, plugin commands (some call AI, under the caps as usual), alert buttons and core's own lines go in the free lane, so they never wait behind a slow answer.
- **A deadline per turn:** the setting `limits.turnSeconds`, 120 seconds by default, from 15 to 600. Past it the turn is stopped through #197's signal, and the owner is told what already ran. Free-lane tasks keep their own time limits.
- **A stuck task can't hold a lane.** If a task ignores its signal, its lane moves on after the deadline plus 60 seconds; in the free lane, after the larger of the deadline and the task's own limit, plus 60 seconds.
- **A button is acknowledged on arrival,** so the phone stops spinning at once. Its action still runs once, in its lane.
- **An alert can be sent without sound** (`AlertMessage.silent`, which sets `disable_notification`). Only `core.back` uses it today.

**The live state**

- `/v1/health` carries the poller's state, its reason in words and since when (`telegram`, `telegramReason`, `telegramSince`).
- `cli doctor` and `cli telegram status` ask the running core for that state. When no core is running they make one `getMe` call with a 5-second limit, to check the token, and never poll.
- Every hub page shows a notice once the poller has been down for 5 minutes.

**Silas says when it is back**

- After the first start of a new build, or after core was down longer than `downtimeMinutes` (5 by default) for any reason, Silas sends one line: it is back, with the build, how long it was away and any new portals. A quick restart says nothing, and a dev build never sends it (`apps/core/src/telegram/back.ts`).
- It goes out silently, as the alert `core.back`, once the poller is up, and gives up after 30 minutes. At a stop, core waits for it at most 2 seconds.
- A line that surely didn't land is retried once, like any alert, and one raised in quiet hours waits for their end (#209). Otherwise a line that can't be sent is logged once.
- Core writes a `core`/`alive` row at start, every minute and at a clean stop, which is how the next start knows how long it was down.

**What core keeps**

`/think` joins `/ask` (ADR-0023), and alert buttons are routed by core (ADR-0015). Apart from the poller's stop, the one-at-a-time queue and the update kinds, ADR-0011's Telegram section stands.

## Consequences

- **The door comes back by itself** after a conflict, a lost token, a rate limit or an outage, without a restart. The cost is a poll every minute while it is broken, which Telegram doesn't mind.
- **A second core is refused at the door,** before it can write the database or poll. Two shells on one machine now give one working core and one that keeps retrying, not two cores fighting.
- **A slow answer no longer blocks the rest:** commands and buttons answer while Silas thinks, and a turn is stopped at its deadline, with the owner told what ran. The cost is that a long job asked for in plain words is cut at two minutes unless the owner raises `limits.turnSeconds`.
- **The owner can see a broken door** in the hub, in `cli doctor` and on `/v1/health`, with the cause and since when, and Silas says when it is back after a real outage.
- **To watch:**
  - a new build's "back" line can be lost if core stops again within seconds of starting;
  - an alert's one retry (#209) is lost if both its tries fail, as a reply is after its three;
  - a task that ignores its signal may still run after its lane has moved on, until its own limits end it.

## Alternatives considered

- **Keep stopping on a conflict, as ADR-0011 did:** it kept core from fighting another poller, but one stray dev core silenced the door until someone noticed. With one core per home, the only other poller is one the owner started, and backing off to once a minute is polite enough.
- **A pid file for the lock:** simpler to read, but a crash leaves it behind and every start has to guess whether that pid is still core. A lock the operating system holds ends with the process.
- **Letting the command line take the lock too:** that would make `cli doctor` unusable while core runs, which is when it is needed.
- **Retrying every failed send, 5xx included:** fewer lost replies, but a 502 or 504 can mean Telegram delivered the message after all, and a photo or a reply twice is worse.
- **One queue with a deadline, and no free lane:** simpler, but a command or a button would still wait up to the whole deadline behind a slow answer.
- **Dropping updates core can't read:** it was the old behaviour, and from the phone it looked exactly like a dead bot.

## Later notes

**2026-11-06: the lanes after #86 and #202.** The two lanes stand. What changed around them:

- **Old messages are held (#86).** Whether a message is late (sent more than 5 minutes before) is decided when its lane gets to it, not when it arrived, so one that waited behind slow turns counts as old too. An old message's turn runs with its changes held for a Run button; an old command or button press is asked about first, apart from the read-only commands (/help, /start, /rules, /day), which just answer (`apps/core/src/confirm/`).
- **The confirm buttons take the turn lane:** a Run may reset chat memory, ask Silas or run held calls, so it never runs beside a turn. A Cancel or an expired press waits its turn too.
- **The update journal (#202).** Each update from the owner's chat is noted before the offset moves past it, and marked when its lane starts it and when it ends (`apps/core/src/telegram/journal.ts`). After a start, updates that never began go through the lanes again, in order, ahead of new ones. One that a stop or crash cut off midway and that could act (words or a press) is reported in the turn lane with what ran, and is never run again by itself; the report offers Run again where it can. One that only got one of core's fixed lines (a sticker, an edit) is answered again.
- **A stop** ends polling first, lets the running task finish for 2 seconds, then cuts it short and gives it 1 second to say so. Nothing waiting starts once core is stopping.

**2026-11-06: the home lock on Windows (#230).** Its test now runs in CI on Windows as well as Linux, in the `empty-home` job, so it left the list to watch.
