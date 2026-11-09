// How long to wait to stay on the plan's downward trend today (#442): the waking time left,
// spread over the uses left under today's limit. Deterministic and pure: no AI, no context and
// no clock of its own, so every "now" (the minute of the day, the minutes since the last use)
// comes from the caller.
// - ahead: one now would come sooner than the pace; wait this long to be on it;
// - on-pace: one now keeps today on the pace (or the rest of today fits under the limit);
// - past-limit: one now goes over today's limit, and the trend turns up.
import type { z } from 'zod'
import type { Pacing, PlanState } from '../contract.ts'
import { duration, perDay } from '../shared.ts'

export interface PacingInput {
  phase: z.output<typeof PlanState>['phase']
  /** Today's limit; null while measuring. */
  limit: number | null
  /** Uses today so far. */
  count: number
  /** Daily average over the 7 days before today, and the 7 before those. */
  avg7: number | null
  prevAvg7: number | null
  /** The median gap between uses over the last 7 days. */
  usualGapMinutes: number | null
  /** Minutes since the last use; null when nothing is logged. */
  minutesSinceLast: number | null
  /** The owner's minute of the day now: 0 at midnight. */
  minuteOfDay: number
  /** The habit's waking window, in minutes after midnight. */
  wake: { start: number; end: number }
}

export function pacingFor(a: PacingInput): z.output<typeof Pacing> | null {
  if (a.phase === 'measuring' || a.limit === null) return null
  const { limit, count } = a
  const next = count + 1
  const usesLeft = limit - count
  const from = Math.max(a.minuteOfDay, a.wake.start)
  const wakingMinutesLeft = Math.max(0, a.wake.end - from)

  if (usesLeft <= 0) {
    const above =
      a.avg7 !== null && next > a.avg7 ? ` and above your 7-day average of ${perDay(a.avg7)}` : ''
    return {
      state: 'past-limit',
      onPaceInMinutes: null,
      targetGapMinutes: null,
      usesLeft: 0,
      wakingMinutesLeft,
      reason: `One more makes today ${String(next)}, ${String(next - limit)} over today's limit of ${String(limit)}${above}.`,
    }
  }

  let targetGapMinutes = Math.round(wakingMinutesLeft / usesLeft)
  const falling = a.avg7 !== null && a.prevAvg7 !== null && a.avg7 < a.prevAvg7
  if (falling && a.usualGapMinutes !== null) {
    targetGapMinutes = Math.max(targetGapMinutes, a.usualGapMinutes)
  }
  // With nothing logged yet there is nothing to wait for.
  const wait = a.minutesSinceLast === null ? -Infinity : targetGapMinutes - a.minutesSinceLast
  const dayOver = from >= a.wake.end
  const runsPast = wait > 0 && from + wait >= a.wake.end

  if (wait <= 0 || runsPast) {
    const average =
      a.avg7 !== null && next <= a.avg7
        ? `, at or under your 7-day average of ${perDay(a.avg7)}`
        : ''
    const fits = dayOver || runsPast ? ', and the rest of today fits under your limit' : ''
    return {
      state: 'on-pace',
      onPaceInMinutes: 0,
      targetGapMinutes,
      usesLeft,
      wakingMinutesLeft,
      reason: `On pace: one now keeps today at ${String(next)} of ${String(limit)}${average}${fits}.`,
    }
  }

  return {
    state: 'ahead',
    onPaceInMinutes: wait,
    targetGapMinutes,
    usesLeft,
    wakingMinutesLeft,
    reason: `Wait ${duration(wait)} to stay on pace: ${String(usesLeft)} left today across ${duration(wakingMinutesLeft)} of your day.`,
  }
}
