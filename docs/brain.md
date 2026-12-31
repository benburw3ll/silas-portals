# How a message moves through Silas

Silas is one part of core with one brain for every door. This page follows one message from a door to the reply and names the file and function behind each step. Paths are under `apps/core/src/`; the words are defined in `AGENTS.md`, "Terms".

```mermaid
flowchart TD
  D["A door"] --> C{"A portal claims it? Telegram only"}
  C -- yes --> P["The portal answers, no AI"]
  C -- no --> A["Assistant.ask"]
  A --> S["touchedPortals: which portals"]
  S --> R["routeTurn: which model"]
  R --> B["buildSystem and userTurn: the prompt"]
  B --> L["runTurn: the tool loop"]
  L -- "a change that waits" --> H["A plan, Run or Confirm"]
  H -- "the owner's press" --> X["Runs, no AI"]
  L --> M["Chat memory, then the reply"]
```

## 1. The door

- **Telegram:** `TelegramDispatch.message()` in `telegram/dispatch.ts`. A portal may first claim a plain message whole, such as a weigh-in (`PluginCommands.claim()` in `telegram/commands.ts`), and answer it with no AI; a portal's slash command goes to it too. The rest goes to Silas.
- **The hub's Try it box:** the action `assistant.ask` in `assistant/actions.ts`.
- **The desktop prompt:** the action `assistant.plan`, same file. Its turns always plan (step 6).

All three end in `Assistant.ask()` in `assistant/assistant.ts`. It checks the daily question limit (50 by default), then reads each portal's state once: a portal that needs setup offers no tools, and the prompt gives its setup step instead.

## 2. Picking the portals

`touchedPortals()` in `assistant/select.ts` picks the portals a message is about, once, before the first round:

1. **Named:** `namedPortals()` looks for each portal's name, id and keywords, through one typo ("ligfhts" is lights), and for terms from the owner's data, such as a room, matched exactly. A term of a portal that reads an outside service (a product's name) is only a hint (ADR-0063). A hint loads its portal only when the message names no other; beside a named portal it loads nothing, and tool search finds that portal if the turn needs it (#1388). The chat's portals of the last 10 minutes join what a message names. A reply takes the portals of the message it quotes (`ChatMemory.quotedFrom()`, no AI).
2. **A follow-up:** naming none within 10 minutes of the last turn keeps that turn's portals.
3. **The router:** only a message with neither gets one small call to the cheapest model (`aiRouter()`), under the AI caps.

Every doubt sends all portals (more than four named, `/think`, a router that failed). Every turn loads core's tools and up to four portals' and sends the rest deferred behind the API's tool search (`sentTools()` in `assistant/prompt.ts`, ADR-0058, ADR-0063), so no portal is out of reach. A loaded portal with more than `PORTAL_LOADED_TOOLS` (20) tools loads only the ones its contract marks `everyday` (its first 20 when it marks none), and its other tools go deferred in their place in the list; its prompt line names them after "more found by search", and a found one runs like any other (`everydayCut()` in `assistant/budget.ts`, ADR-0085). A turn with no tool search loads it whole. Core's four pattern tools (#107) ride deferred beside the search on a turn that already sends it, named after "more found by search" on core's own line, unless `looksLikePattern()` in `assistant/query-load.ts` reads the message as a pattern question ("compare", "trend", "on days when", "after a good night", "average", "usually"); a turn with no search loads them whole. A desktop prompt turn takes every portal with a tool that changes something (`planPortals()`), with no router call.

## 3. Picking the model

`routeTurn()` in `assistant/route.ts` picks the model once per message, with no AI: an owner setting, by default Haiku 5.5, and Sonnet 5.5 for `/think`, an analysis word, a long message or three or more portals named. A follow-up within 10 minutes keeps the model before it. When the smaller model was refused, cut short or used every round with no change done, `shouldRetry()` runs the turn once more on the larger one.

## 4. The prompt

It has two parts, so the part that rarely changes is cached.

**The system prompt** (`buildSystem()` in `assistant/prompt.ts`) stays the same, byte for byte, while the settings and the picked portals do:

- Silas's name and tone, then a line per portal with its tools ("tools not attached to this message" for one not picked; a big portal's deferred tools after "more found by search", the first 40 and a count).
- The built-in rules (`coreRules()`): never claim what a tool didn't confirm, check now instead of later, save a rule only on "from now on…", and more.
- The owner's voice and own rules, which never override the built-in ones.
- The picked portals' masters, each written by `renderMaster()` in `masters/masters.ts` from its charter and the owner's values (goals, tools that wait for an OK), cut by `fit()` to 1,200 characters each.

**The user turn** (`userTurn()`, same file) changes with each message:

- "Now:" with the owner's date and time, and the door.
- The touched portals' days, put together by `todayPart()` in `masters/masters.ts`: today's line and the last seven days' from the daily summary (`DailySummary.forTurn()` in `daily/summary.ts`), with the goals met and not met yet.
- What the last answer's tools did and what Silas sent since, such as an alert (`withNotes()` in `assistant/notes.ts`).
- In a turn that plans, the list waiting now (`planPart()`).
- The owner's words, after the message they reply to, if any.

The last few turns of chat memory go before it as plain text (step 7).

## 5. The tool loop

`runTurn()` in `assistant/loop.ts` sends the prompt, tools and conversation to Claude through `AiService.converse()` in `ai/service.ts`, which reserves the most a call could cost against the AI caps and records the real cost after. Tools Claude asks for run, and their results go back in the next round. Up to 6 rounds may call tools; a 7th may only answer.

A tool is a portal's action, run through `PluginHost.call()` in `plugins/host.ts` as an assistant call: its input is checked against the contract, and any AI call inside it is refused. Silas thinks; tools only return data.

A tool's `may` comes from the portal master (`mayOf()` in `masters/masters.ts`). `never` isn't offered. `ask` runs in a turn the owner started, and the master's text tells Silas to wait for an OK unless the message asked for it. `auto` runs. A change a portal ships as `auto` reads as `ask` until the owner makes it `auto`. One automation may hold the owner's OK (ADR-0082): its own calls on an `ask` action then run with nobody watching, while a hash of its spec and the values that apply still matches (`okStamp()`, `okHolds()` in `automations/engine.ts`, asked by the host's `#guard()`). Only the desktop list's Save with its "Without asking" box ticked and the hub's "Runs without asking" switch give it; Silas, a proposal, a portal and Telegram never do, and `never` still refuses.

Some changes are held: Claude gets "held" and why.

- **A late message** (Telegram, over 5 minutes old): every change waits for a Run button.
- **A turn Silas starts on his own:** its `ask` changes wait for Run. The weekly report (#147, section 8) is the only message Silas starts today, and it has no tools: one `AiService.askJson()` call, so nothing runs and nothing is held.
- **A turn that plans:** every change waits on the list.
- **A turn that read text the owner didn't type** (a voice note, a quote, a photo, an outside service's result, a kept picture a tool handed over to look at, ADR-0098; `assistant/outside.ts`): every change waits for Run, and the next ten minutes' typed messages run only what they name (ADR-0059, ADR-0061). No call gets through: ADR-0080's one exception went with Amazon (ADR-0091).
- **A plain Telegram message:** its first change runs, and up to 20 of the same kind (ADR-0062); a risky one only when named; any other waits on a list.

An answer that promises to check later (`promisesLater()`) goes back once to check now. A turn stopped by a cap or a time limit answers with what its tools already did.

## 6. Plans and confirms

What waits runs only on the owner's press, through the plugin host, with no AI:

- **A plan:** a chat's one list of held changes. `Plans.add()` in `confirm/plan.ts` puts a turn's held calls on it; later turns add or take off. Save runs the stored calls, never Silas's words (`Plans.run()` from the desktop, `Plans.pressed()` from Telegram).
- **Run and Cancel:** a late message's held calls (`confirm/held.ts`), pressed through `ConfirmService.press()` in `confirm/service.ts`.
- **Confirm:** a change to one of Silas's rules or an automation is shown first (`assistant/rule-change.ts`, `assistant/automation-change.ts`).
- **Proposals:** what Silas thinks of himself (an automation, a rule, a memory fact) goes to the inbox with `assistant.propose` (`ProposalService.propose()` in `proposals/service.ts`, at most 3 a day) and changes nothing until the owner's Approve (`ProposalService.approve()`).

## 7. Chat memory

`ChatMemory` in `assistant/memory.ts` keeps each chat's last few questions and answers (6 by default) as text, never a tool call or result. `ChatMemory.remember()` stores each turn with core's record of what its tools did (done, failed or unsure), and the next message starts with it (`ranBlock()` in `assistant/notes.ts`), so Silas never doubts or repeats a change that went through. `ChatMemory.recent()` reads the turns back; `ChatMemory.followUp()` gives a follow-up its portals. `/reset` clears a chat.

Apart from chat memory, `TurnHistory` in `assistant/turns.ts` keeps every turn whole (ADR-0065): the words, the answer as sent, what ran and was held (inputs as gists), and the owner's Run, Cancel or Save on what it held (#1200). It is never sent to Claude; `cli assistant turns` reads it. `TurnMarks` in `assistant/marks.ts` marks the turns that look wrong, with no AI (#1201): an answer that claims a change while no write ran or waits (`claim`), a failed write the answer doesn't mention (`failure`), a portal the answer named but the message didn't carry (`not-attached`), the owner's "no" or a near repeat within two minutes of the answer (`correction`, checked before the daily limit), and a finding saved under `RECENT_MS` after a turn (`finding`). A mark's detail is a word code made, never the owner's; a mark changes nothing and sends nothing. A Claude Code session reads them with `cli assistant marks --open`, keeps its own "read up to" cursor, and never closes one on the real home: `cli assistant marks done` is the owner's.

**Long-term memory** (ADR-0076) is in `apps/core/src/memory/`: facts per portal that the owner sees and edits on the hub's Memory page, recalled into a turn. "Remember …" keeps one; a fact Silas notices by himself waits as a proposal for the owner's Approve. `MEMORY_PROPOSAL` in `assistant/prompt.ts` says which are worth suggesting (a lasting preference, a name, a routine, a limit; never a mood, a one-off or what a portal already stores), at most one a reply, in one line after the answer. A fact the owner declined is never filed again: the proposals service refuses the same words with `declined_before` (#1390).

## 8. What runs with no AI

Much of what Silas seems to do is core's, on its own clock:

- **Automations:** `AutomationEngine.tick()` in `automations/engine.ts`, on an event or each minute; every write still needs its `may`. The owner makes them by asking Silas; a portal ships none unasked. Silas makes one in two calls (#1352): `catalog` with the portal the ask names (the kinds, that portal's names and its lists, each choice with its id, from `catalogRead()` and `portalLists()` in `assistant/catalog-read.ts`), then `save`. A save whose spec has problems is refused at the call (`PlanOwn.refuse`, asked by `Plans.held()` as the turn holds it) and joins no list; one held tells Silas the item's lines and needs (`PlanOwn.told`), so the answer is a sentence or two with no `draft`. A rule can ask a portal how things are now (ADR-0088): a condition `{ check, input, path, op, value }` names a read the portal marks `check: true`, and the engine asks it last (`#askThenBegin()`, `#ask()`), false on any doubt. The catalog read lists a portal's `checks` apart from its actions, with the answer's fields (`checkOf()` in `assistant/catalog-read.ts`); the prompt's `MAKE_AUTOMATION` says a condition on how things are now is a check, that an ask naming two portals reads both catalogs in one round, and that "until I do" is a `wait` on the event the check's description names, then the action that undoes the first. Silas is never told a check's answer: his dry run asks no portal and says the rule runs "if what it asks holds then"; only the hub's and the CLI's dry run ask.
- **Nudges:** `NudgeEngine.tick()` in `nudges/engine.ts` starts a master's nudge at its time unless its goal is met, and climbs its ladder. A lock nudge with `ownerGoals` (ADR-0094) starts one run per goal the owner made on a portal's item, at that goal's time, holding that goal's bulbs red until the item is done or the nudge's day turns (`dayTurnsAt`, 04:00 for To-do's Daily list).
- **The daily summary:** `DailySummary.nightly()` in `daily/summary.ts`, run by the job `core.dailySummary` (`jobs/core-jobs.ts`), stores one row a day with each portal's line, from the portals' own tables.
- **Pattern answers** (#107): `assistant.timeline`, `assistant.trend`, `assistant.compare` and `assistant.correlate` (`assistant/query.ts`) read the shared timeline and work out a metric's days, a trend, two groups of days or a link with the stats module (`stats/`). Silas only explains what they return: n, the strength and a plain line that says "goes with", never "causes", or that there is too little data. A kind whose class the owner keeps from the AI is refused (ADR-0077), and the logs carry the tool, portals, metrics and n, never a value.
- **The trust offer:** `coach/trust.ts` files a proposal to stop asking after five Run presses in a row for one action.
- **The quiet check:** `coach/quiet.ts`, off until the owner turns it on, asks one question when a portal used most days goes quiet.
- **What Silas notices** (ADR-0095): `Notices.run()` in `notices/service.ts`, run by the job `core.notices` at 05:40, gathers the timeline entries a portal gave a `notice`, the goals its `met` hook judges and the tracked reminders. `find()` in `notices/find.ts` is the bar: seven kinds, each with a minimum history and Holm's correction over all its questions. What passes is kept in the `notices` table as ids and numbers; `notices/words.ts` makes the sentence when it is read. No AI, and nothing is sent. Not useful, from any door, keeps a notice out for good, and two of a kind in 90 days rest the kind for 90.
- **The weekly report** (#147, #110): `WeeklyBrief.tick()` in `coach/brief.ts`, run each minute by the job `core.coach`, off until the owner turns it on and sets its day and time on the hub's Alerts page (or with `cli coach on`). It sends once a week at that time, skips a week it finds more than 2 hours late, and claims the week before it sends, so a restart never repeats it. It says only notices the owner hasn't been told in four weeks, at most three, each only when its consent lets it go to the AI (and to Telegram when it goes there). The words are one AI call with no tools, on the chat model, charged as `core:coach` under the caps; `faithful()` in `coach/report.ts` swaps an item that gives a number, a sum or a cause its notice doesn't have for the notice's own sentence, and those sentences go alone when a cap refuses or no Claude key is set. With nothing new it is one line and no AI call. A notice with a fix (#305) files it quietly as a proposal of kind `reminder` or `goal`, and its button under the report approves that one; Not useful declines it. It goes to Telegram as one message and into the desktop chat's memory as one of Silas's turns, so a reply there has it as context; core keeps one unread mark for the prompt's row and the strip's ticker. It is not a nudge. `cli coach preview` prints one and sends nothing; `cli coach run` sends one now.

## 9. What Silas doesn't do yet

- **Learning beyond proposals:** what Silas would change waits for the owner's Approve or a press under the report; the trust offer and the quiet check are counts. He notices patterns by himself (ADR-0095) and learns what not to tell from Not useful. Learning a reminder's time or wording from its outcomes without a press is O6's, and isn't built.
