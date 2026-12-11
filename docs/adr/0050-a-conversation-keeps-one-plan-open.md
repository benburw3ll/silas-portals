# 0050. A conversation with Silas keeps one plan open, on the desktop and in Telegram

- Status: Accepted for building (2026-11-22, from the owner's direction of that day; the security review of the chat's read under the `commands` scope, of how far back a turn reads and of Telegram's plan is in the pull request that builds it)
- Date: 2026-11-22
- Deciders: Benny (owner: the prompt's one message and one reply should be a chat that stays open, where a day is talked through before anything is saved; Silas should read back across every portal; Telegram should talk the same way); drafted by Claude from that conversation and the issues #998 to #1002
- Superseded in part: decision 11, its second point, by [0056](0056-a-telegram-message-runs-the-changes-it-names.md) (a plain Telegram message runs every change it names); decision 12, its last sentence, by #1062 (`/reset` cancels the chat's waiting plan).
- Extends: [0049](0049-the-prompt-is-a-row-of-the-console.md) (decisions 5 and 7). For Telegram it narrows [0025](0025-portal-masters.md): the second change of one message waits.

## Context

ADR-0049 settled one plan turn: a message typed into the prompt becomes a list of held calls, and the owner's Save runs it once. Every message makes a new plan and the last one is forgotten, so nothing can be agreed over two turns: "leave the second one out" has nothing to refer to. The prompt's window shows one reply and replaces it with the next.

What is true today:

- `Plans.create(held)` (`confirm/plan.ts`) stores one turn's held calls as a question of kind `plan`; `run()` and `cancel()` claim it once, within 30 minutes (`CONFIRM_TTL_MS`).
- The `commands` scope "gains no route that reads a portal's data" (ADR-0049, decision 7). A plan turn runs read tools all the same, so a page under that scope can already have Silas read a portal and answer with it, one capped turn at a time.
- `ChatMemory` keeps each chat's last few questions and answers as text. The desktop prompt is one chat on its own channel.
- A Telegram message runs `auto` and `ask` writes at once (ADR-0025). Only a late message holds its writes (#86).
- A turn carries the last seven days' daily lines of the few portals its message touches (`DailySummary.forTurn`, #108). Silas has no way to ask for more days or for every portal. `mayGoToAi()` is the placeholder for consent by class (#112).
- `assistant.plan` is already an action's name: the prompt's turn (ADR-0049). `/plan` is already a Telegram command: the Meals portal's ("change the meal plan").

## Decision

1. **One open plan per chat.** A chat (a channel and its chat id) has at most one plan waiting. A plan turn's held calls are added to it, the same call (action and input) once; with none waiting, a new one is made. Items keep their numbers for the plan's whole life: a number taken out is never given to another item, so "the second one" means the same thing two turns later. A plan holds at most 100 items. Save runs it once and Cancel ends it, as before.
2. **A changed list is a new question.** Each change (an item added or taken out) stores the list as a new row and retires the old one (state `replaced`). A row's calls never change, so a press names exactly the list it was drawn from: a press on a retired list runs nothing and says the list changed. This keeps "what is shown is what runs" without comparing versions.
3. **Time.** A plan lasts 30 minutes from the last plan turn in its chat: each such turn renews it, whether or not it changed the list. One left alone past that is gone, with no note.
4. **Silas sees the list.** A plan turn's user turn carries the waiting list as numbered lines (portal, label and the input cut to 200 characters) under a fixed head, marked as data; with none waiting it says the list is empty. Core builds it from the stored calls, never from an earlier answer.
5. **Changing it by talking.** One new tool of core's, `assistant.planEdit`, is offered only in a plan turn: `{ drop: [numbers] }` takes items out and `{ clear: true }` empties the list. It cannot add an item or change an input: to change one, Silas drops it and asks for the write again, which is held like any other. It changes only the waiting list, never a portal, so it runs in the turn and is not held. Core answers it inside the turn that offered it; called any other way (HTTP, an automation) it is refused. It is not named `assistant.plan`, as the issues have it, because that name is the prompt's turn since ADR-0049 and a contract's name is never given to something else.
6. **What Silas recommends is said, not listed.** Only what the owner asked for is held. A recommendation is in Silas's answer, and it joins the list when the owner says yes in a later message.
7. **After Save or Cancel** core leaves a note in the chat's memory (which items ran, failed or were left out; or that the plan was cancelled), so the next turn never offers to log them again. No AI call.
8. **The chat's window.** The prompt's window shows the chat under the same `commands` token. The scope gains `GET /v1/commands/chat` (the desktop chat's recent turns from chat memory, core's notes about its plans, and its open plan) and `POST /v1/commands/chat/reset` (forgets that chat and cancels its plan). This is the one exception to "no route of the scope reads the owner's data", and it is acceptable because: it answers only the desktop chat, never Telegram's or the hub's; every word in it was typed into that window or answered into it; a page under the scope could already get the same words by asking Silas, who has that memory in every turn; and it reads no portal's data and no setting. The scope's plan routes (`run`, `cancel`) reach only the desktop chat's plan: a Telegram chat's plan is unknown to them.
9. **Reading back.** One tool of core's, `assistant.days`, a read offered on every door: each portal's daily line per day for a stretch of at most **92 days a call** (a longer stretch is asked for in parts), and per portal how many of those days have a line. Its result is at most 7,000 characters; a longer one loses its oldest days and says so. It reads the stored daily summary and today's live lines only: never a portal's tables, and no AI. A line goes to the model only when `mayGoToAi()` lets it, until #112 replaces that; a portal that is off, or whose class is refused, is left out and named as left out. For detail Silas uses the portals' own read tools.
10. **A report is an answer, not a job.** A weekly report asked for in a chat is one turn under the caps: `assistant.days` first, then at most three portals' read tools. Nothing is scheduled, proposed or saved. The scheduled weekly review with proposals stays #110's.
11. **When Telegram plans first.**
    - A message that makes one change runs it as today.
    - A message whose turn asks for a second change: the first has run; the second and every later one of that turn are held, and the turn ends as a plan whose list shows the first as done. _Superseded by [0056](0056-a-telegram-message-runs-the-changes-it-names.md): a later change of the same action on what the message names runs too._
    - A message sent with `/hold` is a plan turn: every change is held. The command is not `/plan`, as the issues have it: that one is the Meals portal's, and a portal's command is never taken from it. "Hold" is the word core already uses for a change that waits.
    - While a chat has a plan waiting, every message in it is a plan turn, so "add the walk too" joins the list and "leave out 2" takes from it.
    - A late message stays #86's: everything held, asked about with Run and Cancel, and never part of a plan.
12. **Telegram's list is one message.** The open plan is one message: a numbered line per item, then Save and Cancel, which are core's question buttons (`wc:<id>:…`) for the row of decision 2. A turn that changes the list edits that message in place, with the new row's buttons. Save runs every item still waiting, with no AI and with the checks every held call gets (its contract, its portal on, `may` not `never`), edits the message to each item's result and removes the buttons; a second press runs nothing. A press takes the turn lane, as every answer to core's questions does, so it never runs beside a turn. Only the chat a plan belongs to may press it, which is checked before the row is claimed: a press from any other chat changes nothing. A list too long to show whole in one message has no Save until it is shorter, only Cancel, so nothing unseen runs. `/reset` leaves a waiting plan standing: its message and buttons are still in the chat. _Superseded by #1062 (2026-11-22): `/reset` cancels the chat's waiting plan first, with nothing run, and edits its message to say so, without its buttons._
13. **Unchanged.** `never` is never offered or run, on any door. Save spends no AI. The AI caps and their path are untouched. Logs hold a plan's id, its actions' names, counts and times: never a message, an input or a result.

## Consequences

- The owner can talk a day through and save once. A plan can now hold what three turns agreed, and its Save is still one press that runs once.
- In Telegram a message that asks for two or more changes costs one more press than before; a quick log of one thing is as fast as ever. `auto` no longer means "runs at once" for the second change of a message.
- A message is tried before core knows how many changes it holds, so in Telegram the first change has already run when the list appears. The list says so, and a Cancel never claims that nothing ran.
- While a Telegram plan waits, even a quick log joins the list. The owner saves or cancels to leave that mode, or waits 30 minutes.
- The `commands` scope now reads one thing: the desktop chat. A page that could run code in the prompt's window could read what was typed and answered there. It still could not read Telegram's or the hub's chat, a secret or a setting.
- One call of `assistant.days` can put up to 7,000 characters of daily lines into a turn. The caps bound the cost; the lines are the portals' own one-line summaries, which a turn already carries for the portals it touches.
- Rows of kind `plan` are written more often (one per change). They are pruned with the other questions after 7 days.
- **Revisit when** #112 lands (consent by class replaces `mayGoToAi()`), when the timeline and the stats module (#105, #107) give Silas numbers to read instead of lines, or when a third door wants a plan.

## Alternatives considered

- **A new plan per turn.** Today's behaviour: it loses what was agreed two turns ago, and "leave the second one out" has no list to act on.
- **Edit the stored list in place, with a version number in every press.** The same guarantee, but every door must carry and compare the version, and Telegram's button data has no room for it. A new row per change makes the id the version.
- **Renumber the items after a drop.** Shorter lists read better, but "the third one" would change meaning between turns, and a press that raced a drop could run the wrong item.
- **Unticked "suggested" items in the list.** A second kind of held call that is on the list but not asked for. The list would no longer be "what the owner asked for", and Save would need a rule for them. Words are enough: the owner says yes and it is held.
- **Let `assistant.planEdit` change an input.** Then an item could differ from the call Silas made and core checked. Drop and ask again keeps one path onto the list.
- **Show the whole chat memory of every door in the prompt's window.** One window with everything; but Telegram's chat holds what alerts and portals sent, and the scope would read far more than what was typed into its own window.
- **A wider scope for the chat's window.** A second token to mint, inject and revoke for one read. The read is narrow enough to live under `commands`.
- **Let Silas query the portals' tables for a report.** No portal's raw rows are core's to read (ADR-0026); the daily lines are what each portal chose to say about a day. Numbers and trends wait for the timeline and the stats module.
- **366 days a call.** The summary allows it, but a year of lines can't fit a tool result, and a report over a year should ask for it in parts or wait for the stats module. 92 days covers a quarter.
- **Plan first for every Telegram message.** One rule for every door; but it would put a button on every quick log, which is most of what Telegram is used for.
- **Ask the model first how many changes a message holds.** A second AI call per message to avoid running the first change. The first change is what a one-change message would have run anyway.
