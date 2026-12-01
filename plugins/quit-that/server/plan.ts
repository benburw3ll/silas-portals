// The step-down plan: today's daily limit, worked out from the plan and the history alone, so
// nothing about the plan's progress is stored.
// - With no start limit, the first BASELINE_DAYS days only measure; the plan then starts from
//   their average, rounded up (the first day is usually a partial one).
// - Every `stepEveryDays`, the limit drops by `stepBy`, down to the goal.
// - A step is held, and the limit kept, when it was passed on more than HOLD_AFTER_DAYS_OVER days
//   of the period that just ended.
// - A habit tracked only (#1357) has no limit at all: its other plan fields wait, unused.
import type { z } from 'zod'
import {
  BASELINE_DAYS,
  HOLD_AFTER_DAYS_OVER,
  type PlanMode,
  type PlanSettings,
  type PlanState,
} from '../contract.ts'
import { tidy } from './amount.ts'
import { addDays, dayRange, daysBetween } from './days.ts'

/** A plan's settings; a missing mode is a step-down plan, as every plan was before #1357. */
export type PlanInput = Omit<z.output<typeof PlanSettings>, 'mode'> & {
  mode?: z.output<typeof PlanMode>
}
type State = z.output<typeof PlanState>

/** A habit tracked only: no limit, no step, nothing held. */
const TRACKING: State = {
  phase: 'tracking',
  limit: null,
  measuringDay: null,
  nextStepOn: null,
  nextLimit: null,
  held: false,
}

/**
 * The plan as of `today`. `hadOn(day)` is a day's total: its uses, or its amount when the limit
 * counts the amount (amount.ts); `start` is the day the plan started.
 */
export function planFor(
  today: string,
  start: string,
  plan: PlanInput,
  hadOn: (day: string) => number,
): State {
  if (plan.mode === 'track') return { ...TRACKING }
  const elapsed = Math.max(0, daysBetween(start, today))
  let limit: number
  let periodStart: string
  if (plan.startLimit === null) {
    const stepsFrom = addDays(start, BASELINE_DAYS)
    if (elapsed < BASELINE_DAYS) {
      return {
        phase: 'measuring',
        limit: null,
        measuringDay: elapsed + 1,
        nextStepOn: stepsFrom,
        nextLimit: null,
        held: false,
      }
    }
    const week = dayRange(start, addDays(start, BASELINE_DAYS - 1))
    const total = week.reduce((sum, day) => sum + hadOn(day), 0)
    // Tidied first, so float noise in a sum of amounts never rounds the limit up a whole step.
    limit = Math.max(plan.goal, Math.ceil(tidy(total / BASELINE_DAYS)))
    periodStart = stepsFrom
  } else {
    limit = Math.max(plan.goal, plan.startLimit)
    periodStart = start
  }

  let held = false
  while (limit > plan.goal) {
    const periodEnd = addDays(periodStart, plan.stepEveryDays)
    if (periodEnd > today) break
    const daysOver = dayRange(periodStart, addDays(periodEnd, -1)).filter(
      (day) => hadOn(day) > limit,
    ).length
    held = daysOver > HOLD_AFTER_DAYS_OVER
    if (!held) limit = Math.max(plan.goal, limit - plan.stepBy)
    periodStart = periodEnd
  }

  if (limit <= plan.goal) {
    return { phase: 'goal', limit, measuringDay: null, nextStepOn: null, nextLimit: null, held }
  }
  return {
    phase: 'stepping',
    limit,
    measuringDay: null,
    nextStepOn: addDays(periodStart, plan.stepEveryDays),
    nextLimit: Math.max(plan.goal, limit - plan.stepBy),
    held,
  }
}
