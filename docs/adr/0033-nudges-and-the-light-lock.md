# 0033. Nudges and the light lock

- Status: Accepted (2026-11-16, from the owner's request for the red light (O14) and issue #145)
- Date: 2026-11-16
- Deciders: Benny (owner: a goal missed by its time holds a room's lights red until it is done); the engine's shape drafted by Claude from #145 and the run's design

## Context

Silas speaks only when spoken to. Alerts ([0015](0015-alerts-in-core.md)) are the one proactive path, and each is a single message about something that went wrong. A coach needs small, timed cues that step up a little, stop once the thing is done, respect quiet hours and never flood the owner (#145).

On 2026-11-16 the owner asked for a stronger step: if a goal isn't met by its time, a room's lights turn red slowly and are set back to red whenever someone changes them, until the goal is met. This reverses one line of #145 ("a light cue never changes a light's state"), with the owner's OK. Holding a room's lights is the riskiest thing a nudge can do: a red room that nothing will ever release is the failure to design out.

## Decision

1. **The lock is a step of a nudge, not an engine of its own.** One nudge engine in core (`apps/core/src/nudges/`) runs every ladder. A lock therefore gets quiet hours, the budget, the buttons, the window, resolve-by-event and tracking (#146) from the same code as every other step.
2. **Typed steps.** A portal master's `nudges` holds nudges beside its check-ins (`packages/sdk/src/nudge.ts`): `{ name, title, description, text, startAt?, resolveOn?, window?, ladder?, share?, quietHours? }`. A step is `message` (Telegram with Done, Snooze and Not today; `silent` maps to the alert's `silent`), `cue` (`short` or `long`, a breath of light that changes no light's state) or `lock`, each `afterMinutes` from the start. A declared ladder holds at most three steps and one lock; without one, core's default runs (a quiet message at 0, a short cue at 20, the message again with sound and a long cue at 45). `masterProblems()` refuses a longer ladder, a second lock, a want or event the portal doesn't have, and a start time that isn't a time-of-day want. `text` is the plugin's own light Markdown: no AI at run time.
3. **What the owner sets, and where.** Every nudge, cue and lock ships off. Per nudge, in the portal master's values (`PATCH /v1/masters/<id>`, `cli masters set`): `on`, `share` (the most of the daily budget it may use, 0 to 1) and `lock: { on, room }`, where `room` is an id the lights portal answers in `hue.rooms`, never a name in code; only a nudge whose ladder has a lock step takes a lock. Globally, in the `nudges` settings row: quiet hours (22:00 to 07:00 by default), the daily budget (5) and each portal's share (2), the snooze minutes (30), the cue's switch, action and room, and for locks `lockAction` (`hue.lock`), `unlockAction` (`hue.unlock`), `fadeMinutes` (10) and `colour` (`#ff0000`). A nudge's declared `quietHours` add to the owner's.
4. **The caller kind `nudge`.** Core calls a cue, lock or unlock action through the plugin host as `caller: { kind: 'nudge', id: <nudge name> }`, guarded exactly like an automation: it is checked against its chain and `may`, audited, gets no AI, and a write runs only at `may: auto`; an `ask` write is refused with `needs_ok`. A light step whose switch is off, whose room isn't set, or whose action isn't at `auto`, missing or refused, is skipped and logged by name; the ladder goes on. Core reaches the lights only through the actions the settings name: it never imports a portal.
5. **Every end path ends a lock.** A nudge ends when its `resolveOn` event comes and, when it names a want, the master's `met(want, day)` is true for the nudge's own day (`acted`, by `event`); on Done (`acted`, by `button`) or Not today (`dismissed`, by `button`); when its window ends (`expired`, by `window`); at the first tick inside quiet hours, for a nudge that holds a lock (`expired`, by `quiet`); and when the nudge or its lock is switched off or its portal is disabled (`dismissed`, by `off`). A lock nudge's window runs to the start of quiet hours unless it declares one. On each path the engine marks the row ended with the unlock owed in one write, then calls the unlock action with the lock's key, and clears the debt only when the action answered; every minute it retries each owed unlock, whatever the switches say, until it answers. The lock's state is written to the nudge's row before the lock action is called, so a crash between the two leaves a row that every end path unlocks; an unlock of a key the lights never saw is harmless. A clean shutdown of core ends nothing: the rows stay and the job picks up after a restart, without repeating a step.
6. **The boundary on light state.** A cue never changes a light's state. A lock does, with the owner's OK of 2026-11-16, and always restores: the lights portal keeps one snapshot per room and puts it back when the room's last lock ends (#489). A lock never runs in quiet hours.
7. **Events and logs carry no text and no keys.** Core publishes `core.nudgeStarted`, `core.nudgeEnded` (with `outcome`, `by` and `seconds`) and `core.nudgeDodged` (the want was already met at its time, so nothing started), each with the nudge's and its portal's names, the nudge's day, whether its lock was on, and the time; not retained. Logs hold nudge names, steps, outcomes and statuses, never the text, a key or a room id.

## Consequences

- One engine owns every way a nudge ends, so "the room stays red" can only come from a row the job still sees, never from a lock nothing remembers.
- The lights portal has to make `hue.lock` idempotent per key and `hue.unlock` safe for an unknown key, so a re-dispatch after a restart changes nothing.
- A portal that keeps a score (the Red Light portal, #491) listens to the three core events; it never ends a lock itself.
- The owner sees a nudge's name, switch, share, lock and room in `GET /v1/nudges` and `cli nudges list`, and changes the global settings with `PATCH /v1/nudges/settings` (admin).
- Revisit if a second kind of state-changing step appears: it should join the ladder, with its own release on every end path, rather than grow a second engine.

## Alternatives considered

- **A lock engine beside the nudges.** It would need its own quiet hours, budget, buttons and end paths, and two engines could disagree about whether a goal was met. Lost to decision 1.
- **Untyped steps (a channel name and a minute).** Simpler to declare, but a lock needs its own rules (one per ladder, never in quiet hours, always released), which a type states and `masterProblems()` checks.
- **Calling the lock action, then writing the row.** A crash between the two would leave a red room no row knows about. Lost to decision 5's order.
- **The lights portal running the deadline itself.** It would have to read another portal's goals and data, which portals never do ([0026](0026-portals-talk-through-core.md)).
