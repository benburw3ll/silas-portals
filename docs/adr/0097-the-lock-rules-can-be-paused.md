# 0097. The lock rules can be paused, from Red Light's body and by asking Silas

- Status: Accepted 2026-12-29 (the owner asked for it: one switch that stops the red lights until it is switched back, and Silas able to flip it from the phone)
- Date: 2026-12-29
- Deciders: the owner (asked for the switch and for Silas to set it); drafted by Claude
- Amends: [0037](0037-rules-from-a-portals-body.md) (decision 2 and condition 2: `PORTAL_CORE_ACTIONS` gains one pair, `nudges.pause` for `red-light`; condition 17: Silas sets the pause himself, and still only proposes a rule) and [0033](0033-nudges-and-the-light-lock.md) (one more reason a lock does not run, and one more end of a run that locks)

## Context

A lock rule turns a light red when a goal isn't done by its time (ADR-0033, ADR-0037, ADR-0094). The rules are the owner's routine, and a routine has weeks off: a break, or a trip, when the goals are not being done and nobody is home to see a light. Until now the only ways to stop the lights were to delete each rule or switch each one off, and then to make them again; `hue.unlockAll` (#490) lets the held lights go once, and the next deadline turns them red again.

What is true today:

- The engine decides whether a run locks when the run is made (`locks` on its row: the ladder has a lock step and the rule's lock is on), ends a run that locks when its lock is switched off (`dismissed`, by `off`), and asks `lockRefusal` before each lock call (`apps/core/src/nudges/engine.ts`, `steps.ts`).
- One run per nudge, key and day: a run made today is never made again today.
- Red Light counts only runs whose events say `lock: true` (`plugins/red-light/server/index.ts`).
- The owner's lock-rule actions are core's, reached only through the owner's door from an allow-listed portal's window (ADR-0037 decision 2), and Silas reaches a rule only by filing a proposal (condition 17).

## Decision

1. **One switch for the home.** Core keeps it: a row of its own beside the nudge settings (`settings`, owner `nudges`, key `pause`: `{ paused, since }`), read with the settings wherever the engine reads them and written by one function, `LockPauseSwitch.set` (`apps/core/src/nudges/pause.ts`). A change of the nudge settings never writes it.
2. **While it is on, no lock rule applies.**
   - A run that is made has no lock (`locks: false`), as a run whose rule's lock is off: its messages go as before, no light turns red, and its events say `lock: false`, so nothing is counted in Red Light, a dodge neither.
   - Every open run that locks ends at once, `dismissed` by `off`, exactly as a lock switched off ends it, and its lights go back. A run that held a light counts as failed for its day, and one that held none as unlit, as before: a pause erases nothing that already happened.
   - `lockRefusal` answers `paused`, so a lock still pending after a restart is not sent again.
   - The switch is written first, then the runs end, then the event goes out; the next tick ends any run the first pass missed.
3. **Resuming only clears the switch.** Each rule applies again from its next deadline. A deadline that passed during the pause turns no light red afterwards: its run for the day was made without a lock, or had ended. No rule, time, bulb or switch is changed by a pause or a resume.
4. **Two doors, one function.**
   - **The owner's click** in Red Light's body: core's `nudges.pause { paused }`, one more of the owner's actions of ADR-0037 decision 2, with the same gate (the `http` door with Red Light's exact scope, or the admin token; refused to every other caller before the input is read) and the same audit row. The pair is `red-light`'s alone: it is the whole home's switch, so To-do, which reaches only its own goals, does not get it.
   - **Silas, on the owner's ask**: core's own tool `assistant.pauseLights { paused }`. It writes with no proposal, and at once wherever the owner's first change in a message runs at once (a plain Telegram message, ADR-0056): the desktop prompt's list, a late message, a later change in the same message, and a chat whose memory holds recent outside text hold it for the owner's button, as they hold any change. It is refused in a turn Silas started (`ownerAskedOnly`), it is no automation's, and no portal can name it in `uses`.
5. **Why Silas may set this and not a rule.** A rule is new behaviour: it picks a goal, a time and a bulb, so the owner reads one plain line and presses Approve (ADR-0037 condition 17). A pause picks nothing. Pausing can only stop lights from turning red and let go of the ones held; resuming can only put back the rules the owner set, as he set them. The worst a wrong call does is one or the other, the body and Silas's answer both say which, and one word undoes it.
6. **Red Light shows it.** `nudges.list` answers `paused: { since } | null` beside the rules, and `red-light.score` carries it, read from core each time and never kept. Core publishes `core.lockPauseChanged { paused, at }`, which Red Light listens to so its body shows a pause Silas made at once. The body has the switch at its top, says "Paused" with since when, and counts down to no deadline; the line reads "Paused".

## Security conditions the build must meet

1. **The owner's door only, for the action.** `nudges.pause` is on `PORTAL_CORE_ACTIONS` for `red-light` and nothing else; the pin test holds the list with this pair added. A portal's server code, a job, a listener, an automation, a nudge, Telegram and Silas get `not_allowed` from it, as from the others.
2. **The widget only on a click.** The body calls `nudges.pause` from the switch's click handler alone; a test mounts it and sees no call.
3. **Silas only on the owner's ask.** `assistant.pauseLights` is refused in a turn Silas started, and a turn that read outside text, or whose chat memory holds recent outside text, holds it for the owner's button like every other change (ADR-0059): its input is one switch, which no words can name. Its prompt line says: only when the owner asks in this message.
4. **Every end still releases.** A pause ends runs through the engine's one end path, so the unlock is owed and retried as for any other end (ADR-0033 decision 5). A test pauses with a light held and sees the unlock.
5. **Nothing personal.** The event carries a switch and a time. Logs carry the switch and a count, never a rule, a room or a light.

## Consequences

- A break is one click or one message, and coming back is one more. The rules are as they were.
- The score has no days for a pause: nothing came due. The run that was red when the pause began stays counted as failed, since its light did turn red.
- Pausing ends today's open runs, so resuming the same day does not turn those lights red again; they apply from tomorrow's deadline.
- A nudge with a message and a lock keeps its message during a pause. The pause is of the lights, not of the reminders: those have their own switches.
- An automation of the owner's own that calls the lock action (`hue.lock` with a key of its own) is not a lock rule and is not paused. No home has one today; revisit if one does, by refusing the lock action itself while the pause is on.
- Core's own tools grow by one, loaded on every turn (ADR-0058): about 900 characters.

## Alternatives considered

- **Switch every rule off, and on again later.** It needs a record of which were on, and a rule made or deleted meanwhile makes that record wrong.
- **Keep the runs and only hold the lock back.** A run would sit open with its light due, Red Light would show it overdue all through a break, and resuming would turn every overdue light red at once.
- **The pause in the lights portal** (`hue.lock` refusing). The engine would go on making runs that lock nothing: unlit runs and dodges counted through a break, and "Overdue" on the body.
- **A tool of Red Light's own that calls core.** It would need a portal's server code to reach one of core's writes, which ADR-0037 condition 1 refuses to every portal. Silas's tool is core's own instead, as his light-rule tools are.
- **Silas proposes the pause, the owner approves.** A second tap for something the owner just asked for in words, with nothing in it to check.
- **A pause with an end date.** The owner asked for one that holds until it is switched back; a date would be a second thing to get wrong on a trip that runs long.
