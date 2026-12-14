# 0094. A lock nudge can hold the owner's own goals, each with its time and bulbs

- Status: Accepted 2026-12-14 (the owner asked for a Daily list whose items hold a bulb red until ticked and count in Red Light, and left the shape to the session)
- Date: 2026-12-14
- Deciders: the owner (asked for an every-day item, "Item A by 23:00, or Example Lamp turns red", that holds red until it is ticked, counts in Red Light, and whose day turns at 04:00); drafted by Claude from #1471 and #1472 of O48
- Amends: [0037](0037-rules-from-a-portals-body.md) (decision 4: a goal on the list is no longer only one a portal ships; decision 2 and condition 2: `PORTAL_CORE_ACTIONS` gains `nudges.removeGoal` and pairs for `todo`) and [0068](0068-light-rules-and-signals.md) (decision 8: where a light rule is made)

## Context

A lock rule hangs off a lock nudge a portal declares in its manifest: one want time and one light list per nudge (`MasterNudge`, `NudgeValues.lock`, ADR-0037 decisions 4 and 6). ADR-0037 decision 4 says a portal gets a goal on Red Light's list "by shipping a lock nudge in its master, never by a setting". That fits the weigh-in, one goal a day. It does not fit To-do's Daily list, where the owner makes the items: each wants its own deadline and its own bulbs, and the owner adds and removes them.

What exists: `PluginNudges.start(nudge, key)` already keeps one run per nudge, key and day (#525); `resolveOn.key` resolves only the runs a payload field names (#514); the engine records a lock's lights on the run's row before the call and releases by a key on every end path (ADR-0033 decision 5, ADR-0037 decision 7). A run's day is the owner's calendar day, so a lock never outlives midnight (ADR-0066), while the owner's late-evening items run past midnight, as Meal's day already turns at 04:00.

## Decision

1. **One declared lock nudge holds many owner goals.** A nudge with `ownerGoals: true` has a lock step and no `startAt` (the manifest checks refuse it otherwise). Its master values gain `goals`, by key: `{ title, time, lights, backAfter }`. A key is the portal's item id, 1 to 64 of `[A-Za-z0-9_-]` (`GOAL_KEY`, an `EventId`); a title is one line of 1 to 80 characters; a time is `HH:MM`; at most 20 goals a nudge (`MAX_OWNER_GOALS`); lights and `backAfter` as `lock`'s. A goal always holds at least one light: one left with none is removed, and a nudge left with no goal is switched off, as a list's last light does today. A stored home without goals reads `{}`.
2. **A goal exists only by the owner's click.** It is made, moved and removed by core's owner actions (`nudges.setLight` and `nudges.setTime` with a `key`, `nudges.removeGoal`, `nudges.clearLight`, `nudges.setBack`) from a portal's own window, under ADR-0037 condition 1. Never by a default, a proposal or Silas: `assistant.lightRules` lists goals read-only, and `assistant.lightRule` refuses an `ownerGoals` nudge ("set it on the item in To-do"). This replaces ADR-0037 decision 4's "never by a setting" for these nudges only: the portal still ships the one nudge; the goals under it are the owner's values.
3. **The engine runs each goal on its own.** For an `ownerGoals` nudge that is on, each goal starts at its time within the nudge's day. The master's new `knows.goalMet({ nudge, key }, day)` answers first: true records a dodge (with the key), null means the portal has no such item and nothing starts, false (or no hook) begins a run keyed by the goal's key. Its lock holds the goal's lights and no room, under its own lock key; a pending lock goes again to the recorded lights, and a goal removed, or a light taken off it, while its run is open ends the run `dismissed` by `off`, as a deleted rule does (ADR-0037 decision 7). Its item's event resolves only its run (`resolveOn.key`). `ctx.nudges.start` answers `unknown` for such a nudge: its runs come from the goals.
4. **A nudge's day may turn after midnight.** `MasterNudge.dayTurnsAt` (`"00:00"` to `"06:00"`, default `"00:00"`) sets the local time a nudge's runs' day turns: the run's day, `untilDayEnd`, and a lock's latest end. With `"04:00"`, a run started at 23:00 holds until 04:00 the next morning, and a goal time before `"04:00"` belongs to the night that ends the day. The day is read from the local clock (as Meal's is), never by taking hours off. Nudges without it run exactly as before.
5. **The events carry the goal's key.** `core.nudgeStarted`, `core.nudgeEnded` and `core.nudgeDodged` carry `key` for an owner goal's run, and nothing new for any other run, whose key may hold anything and never goes out. So Red Light counts each goal apart.
6. **A goal's run is outside the nudge budget.** It sends no message, the owner's click made it, and a nudge holds at most 20. A goal's run neither waits for the budget nor takes a place in it, so five Daily items never hold back the weigh-in, nor the weigh-in a Daily item.
7. **One light, one rule covers goals.** The store's check (ADR-0037 condition 11) counts every nudge's `lock.lights` and every goal's `lights`, inside the write's one transaction.
8. **A portal other than Red Light reaches only its own.** `PORTAL_CORE_ACTIONS` pairs `todo` with `nudges.setLight`, `setTime`, `clearLight`, `setBack`, `allowLock`, `list` and the new `removeGoal`, and `red-light` with `removeGoal`. Red Light (the lock rules' keeper) and the admin token may act on any lock nudge and light, as today. Any other paired portal may name only its own nudges (`<its id>.`) and only lights its own goals hold, or none: anything else is refused `not_allowed` and audited. Its `nudges.list` lists only its own nudges' rules. Only Red Light may file a `nudge` proposal from a portal, as before.
9. **The views name each goal.** The reduced `GET /v1/nudges` (Red Light's) gives an `ownerGoals` nudge no entry of its own but one per goal, with its `key`, its title as `goal`, its time, lights, minutes and next start; every entry gains `key` (null for a nudge's own) and `ownerGoals`. The admin view keeps one entry per nudge, as the hub lists them. `nudges.list` rules gain `key` and `lights`, and the answer gains the lock's readiness (`lock`), so a portal whose token can't read `GET /v1/nudges` can show the Allow line.
10. **Where a light rule is made** (ADR-0068 decision 8): as before, and a Daily item's lock rule on its item in To-do.

No AI runs anywhere in this. Logs carry nudge names, key lengths and counts, never a title, a key or a light.

## Consequences

- To-do ships one nudge, `todo.daily`, and the owner gets one rule per Daily item, counted by Red Light per goal.
- Red Light's tables need a key per run (its own migration) to keep goals apart.
- A goal whose item the portal no longer knows is asked about at each tick of its day (`goalMet` answers null); the portal removes the goal with its item.
- A run that ends while its portal is off after a restart carries no key on its event, since core can no longer tell it was a goal's.
- Revisit if a second portal wants owner goals with messages or cues: the budget exemption (decision 6) is for runs that only lock.

## Alternatives considered

- **Owner goals under one declared lock nudge, set only by the owner's click through core's checks** (chosen): nudges stay declared in code, every value is the owner's, and the lock, its release and its score reuse the engine's one path.
- **An owner automation with `hue.lock`.** Possible today, but Red Light would not count it (no nudge run, no dodge, late or fail), and a rule switched off while its bulb is red could leave the bulb red, since no run owes the release.
- **A nudge per item, declared at run time.** Refused: nudges stay declared in a portal's manifest, checked at start, so a portal can't grow what core runs by writing rows.
