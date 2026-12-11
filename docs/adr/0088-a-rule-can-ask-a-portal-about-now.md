# 0088. A rule can ask a portal how things are now

- Status: Accepted (2026-12-03, in the pull request that builds it)
- Date: 2026-12-03
- Deciders: Benny (owner: asked Silas for a rule across two portals, found he could not make it, and asked for "a system" that fixes it for other pairs of portals too; picked "Held red until done" for the light); drafted by Claude
- Superseded in part by: [0093](0093-presence-is-decommissioned.md) (Presence's check `presence.now` in decision 9: Presence is decommissioned; the other checks stand)
- Amends: [0068](0068-light-rules-and-signals.md) (the condition kinds an automation has, and security condition 6 for a portal body's check)
- Builds on: [0026](0026-portals-talk-through-core.md) (portals reach each other only through core), [0036](0036-what-silas-may-sense.md) and [0077](0077-consent-by-class.md) (what may reach the AI), [0082](0082-a-ticked-save-is-the-ok.md) (the OK one automation holds)
- Records: #1413, the first issue of O47 "Rules that ask a portal how things are now"; built in #1414 to #1419.

## Context

The owner asked Silas for two things in one message: a task that comes back on a weekday, and a room's lights held red when that task is not ticked off by a time, until it is. Silas added the task, found no condition that fits, offered a weaker rule (red at the time whatever the task says) and ended on a question. The turn history showed why:

- An automation's conditions read a trigger's payload, the latest event of a topic, a time window, weekdays and the sun. None reads how a portal's data stands now. "If I haven't …" is a fact about now, and no event says that something has not happened.
- The one rule of this shape that works, the weigh-in light, is a goal with a nudge built by hand for one portal. Building one per pair of portals does not scale, and a portal may ship no nudge or light the owner did not ask for (AGENTS.md, rule 12).
- A weekly task was a new row each week with a new id, planned a number of days after it was ticked, so a rule had nothing lasting to name and the task drifted off its weekday.

Everything else was there: a rule can lock a room's lights with a key, wait until an event, and end the lock (ADR-0033, ADR-0068 decision 5).

## Decision

1. **A portal marks a read as a check.** `check: true` on an action's contract. A check changes nothing, is automatable and not internal, has a `label`, and answers one flat object of switches, numbers and fixed words (an enum), each of which may be null or left out. No free text, no list, no nested object. `pnpm check` refuses a check that is none of that (`checkProblem` in the SDK, `checkActionProblems` in `scripts/lib/check-plugins.ts`).
2. **A sixth condition kind.** `{ check, input?, path, op, value }`: the check's name, what it is asked with (a value may be a `{ param }`), the answer's field, and the comparison. A spec holds at most three (`MAX_AUTOMATION_CHECKS`). The engine's own check of a spec refuses a name that is not a check, a write, a field the answer does not have and an input the check does not take, each by its field (`specProblems`).
3. **Asked last, and only when it decides something.** The engine asks a rule's checks after its trigger matched, its other conditions hold, and the loop guard, the parked run and the limits let it run. It asks through the plugin host as the automation's own read (`{ kind: 'automation', id }`), so the portal's switch, the owner's `may` (Never refuses) and the audit apply as for any call. It uses no OK (ADR-0082): a read needs none.
4. **Any doubt is false.** A refusal, a failure, no answer in 2 seconds (`CHECK_TIMEOUT_MS`), a field the answer lacks, or an action that is no longer a check reads false. A false check is a `condition` skip: no run, no run-log row, no cooldown used, and a parked run left as it is. A parked run whose turn comes while a new trigger's checks are asked (the event it waits for can be the one that asked) keeps that turn: it carries on when the asking ends, unless the new run replaced it.
5. **Bounded.** Three checks a spec, asked in order, the first false ending the round. One automation asks at most twelve rounds a minute (`MAX_CHECK_ROUNDS_PER_MINUTE`); the thirteenth is a `condition` skip that calls no portal, logged once a minute by id.
6. **Where an answer may go.** Into the engine's comparison, and into the admin's own dry run (the hub's Automations page and the CLI), which asks and shows each reading. Nowhere else: not a log, an alert's text, an event, the run log, a summary line, a proposal, Silas (his tool results, his preview of a rule, the prompt) or a portal's body. Those never ask a portal: their dry run says each check was not asked, and what everything else allows "if what it asks holds then". A portal body's check of a light rule (ADR-0068 security condition 6) that asks another portal's check says nothing about now: `fires` is null. When a rule ran says when its checks held, so where the owner's consent keeps a check's answers from the AI, Silas reads that rule with no runs, skips or last run, and with why they are left out.
7. **A check is asked once, never polled.** "Until I do" is not a second check. It is a `wait` until the event that ends it, then the action that undoes the first: lock with a key, wait until the event, unlock with the same key. A check's description names that event, so whoever writes the rule finds it in one read. The summary reads those three actions as one line.
8. **Silas reads checks from the catalog.** A portal's catalog read lists its `checks` apart from its actions: the name, label, `may`, description, what it is asked with, and the answer's fields with their types. A check whose class the owner's consent keeps from the AI (ADR-0077) is its name with why it is left out. The read with no portal says which portals have checks. Silas writes the condition and saves on the owner's press, as before.
9. **Portals declare, the owner makes.** A check ships with no automation, nudge or light. The first six: To-do (`todo.taskDue`, `todo.today`), Weight (`weight.today`), Meal (`meal.today_check`), Quit That (`quit-that.today`) and Presence (`presence.now`).
10. **A repeating task keeps one id.** To-do's `chore_id` is the id every copy of a repeating chore shares; `todo.tasks` lists tasks by it, `todo.taskDue` is asked with it and `todo.taskDone` carries it. A chore may repeat on set weekdays (`repeat_on`), which keeps it on its weekday when ticked early or late.
11. **No AI.** A check, its comparison and the words about it are code.

## Security conditions the build must meet

1. **A check can change nothing.** The engine refuses a check that `mutates` when the spec is checked and again when it is asked, and `pnpm check` refuses the contract. Tested with a write named as a check.
2. **The answer stays in the comparison.** Only `dryRun({ ask: true })` asks outside a run, and only the hub's admin routes and the CLI pass it. Silas's preview, the proposals path and `automations.checkOwn` are tested to ask no portal and to read the same for a check that would hold and one that would not. Silas's read of a rule is tested to hold no run or skip once its check's class is kept from the AI.
3. **The owner's settings win.** A check set to Never, or whose portal is off, reads false; the refusal is audited by the host as any refused call is.
4. **It cannot be used to flood a portal.** The three-a-spec and twelve-a-minute bounds, tested with a thirteenth trigger that calls nothing.
5. **Logs and the audit hold ids, counts and outcomes.** Never an input, a field's value or a task's title.
6. **Ready for two.** Invented tasks, rooms, pets and times in code and tests; every rule lives in the home's database.

## Consequences

- "If I haven't done X by T, then Y until I do" is one rule between any two portals. A portal joins by declaring one read; core changes for none of them.
- The rule the owner asked for is three parts they can read: the time, the check, and the hold. It appears on the hub's Automations page and, while it holds a light, Red Light's alarm says a rule holds it.
- A rule's hold on the lights is a lock, so its calls are `ask` until the owner lets that rule run without asking (ADR-0082). Saved over Telegram it is switched off, with that one step named.
- Silas cannot tell the owner whether a rule with a check would run now. The Save card says so, and the hub's dry run shows it. That is the cost of keeping a portal's yes-or-no away from the model.
- A check is a yes-or-no about a portal that anyone who can save a rule and watch its effect can read. Only the owner's press saves a rule, so that is the owner reading their own data.
- To watch: a slow portal costs a trigger up to 2 seconds a check; a rule on a busy event is held to twelve rounds a minute.
- Revisit when a rule needs a check that stays true over time ("while"), or an answer that is a text or a list.

## Alternatives considered

- **Let a condition call any read.** Reads answer names, notes and health values in shapes the engine cannot compare safely, and each would be a new way for a value to reach a summary or a log. A check is a contract a portal chooses to offer.
- **An event for every state.** "Not done by 20:00" has no event unless every portal ships a clock for every question. That is the engine's job.
- **Poll the check while a rule holds.** A second scheduler and steady load on a portal, where the event that ends the hold already exists.
- **A goal and a nudge per pair of portals,** as the weigh-in light is built. One hand-built pair per ask, and against rule 12.
- **Let Silas's preview ask the check.** It would hand the model a yes-or-no about a health-class portal outside the consent path. The admin's dry run shows it to the owner instead.
- **A signal instead of a lock.** A signal clears when its light is switched off; the owner asked for a light that stays red until the task is done.
