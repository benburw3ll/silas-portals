# 0066. No quiet hours: nudges, locks and alerts go at any hour

- Status: Accepted 2026-11-25
- Date: 2026-11-25
- Deciders: Benny (owner: never wanted quiet hours and asked for them gone, for nudges and alerts both, "Alerts too"); drafted by Claude from #1202 to #1205
- Supersedes in part: [0015](0015-alerts-in-core.md) (the #209 note's quiet hours and each alert's quiet mode), [0033](0033-nudges-and-the-light-lock.md) (quiet hours in decisions 1, 3, 5 and 6) and [0037](0037-rules-from-a-portals-body.md) (decision 5's quiet-hours refusal, and decision 12's quiet-hours end)

## Context

Every home has had nudge quiet hours, 22:00 to 07:00 by default (ADR-0033): a nudge due in them was held, every open lock ended at 22:00, and a lock rule's time inside them was refused (ADR-0037). Alerts had quiet hours of their own (#209, under ADR-0015): each alert sent, held or dropped in them by its `quiet` mode, held by default, and an alert set to send also broke the ceiling per hour. Portals could declare quiet hours of their own on a nudge, and the `untilQuiet` window ended a lock nudge when quiet hours began.

The owner never wanted quiet hours and asked for them gone, what is built and what is planned, for alerts too. What stops a flood is already there without them: the daily budget and each portal's share for nudges, and the ceiling per hour for alerts.

## Decision

1. **No quiet hours.** Nothing in core holds, drops or ends a nudge, a lock or an alert for the hour. Everything goes when it comes due, at any hour. There is no setting for quiet hours, for nudges or alerts, and no per-alert quiet mode.
2. **A lock nudge's default window runs to the end of its owner day.** The SDK's window is `untilDayEnd` (with `untilQuiet` kept as a deprecated alias that means the same), the default for a ladder with a lock step. An open lock never outlives its owner day, whatever the nudge's window says: the first tick after the day ends ends it `by: 'window'` and calls its unlock.
3. **A lock rule's time is any `HH:MM`** the want's own schema takes. `nudges.setTime`, a `nudge` proposal and a rule made in a portal's body all take it.
4. **The ceiling per hour exempts no alert.** Past it, every alert is folded into the one silent summary.
5. **Kept:** the daily budget, the per-portal share, snooze, the ladder, the locks and every end path's unlock, and each alert's switch, snooze, mute, cooldown, the ceiling and the one retry.
6. **Old rows still read.** A saved nudge settings row or alert delivery row holding `quietHours` reads with its other fields kept, and the next change drops it. An alert row's `quiet` is ignored. `quiet` stays in the nudge end and hold reasons and in `core.nudgeEnded`'s `by`, for rows written before, and nothing writes it. An outbox entry held before is sent on the first tick. No migration.
7. **The SDK stays at `apiVersion` 1.** A nudge's own `quietHours` stays on the type, deprecated, accepted and ignored, so a plugin that sets it keeps loading. A start's `held` is `'budget'` only.

The quiet check (`coach/quiet.ts`, `learns.quiet`, #513), a question for a portal gone quiet, is not quiet hours and stays.

## Consequences

- A nudge or an alert due at night goes at night. The owner's tools for that are the nudge's own time and switch, the budget and the ceiling, and each alert's switch and snooze.
- A lock started late in the evening holds the lights until it is met, Not today, a switch or the end of its owner day, not until 22:00.
- An alert that used to break the ceiling (set to send) is now folded into the summary past it, like every other.
- The hub loses its quiet-hours controls; the CLI's `quiet=` options are refused as unknown.
- Revisit if the owner asks for a time the house should stay dark: that is a new decision, not a return of these settings.

## Alternatives considered

- **Keep quiet hours, default them to none.** Less code removed, but it keeps a setting the owner never wanted and every path that reads it. Lost to the owner's ask.
- **A per-alert "break the limit" switch.** It would let an alert such as the doorbell pass the ceiling. Lost: no alert is exempt, and nothing new is added.
- **Drop the `untilQuiet` literal from the SDK.** It would break a plugin that declares it. Lost to the versioned contract (AGENTS.md, rule 9): kept as an alias.
