// Where a habit stands right now, from its entries alone: today's numbers, the plan's limit, and
// a verdict with the numbers behind it.
// - measuring: the plan's baseline week;
// - excessive: one more now would go over today's limit;
// - cutting down: under the limit, and the daily average is below the week before's;
// - moderation: under the limit, but the average isn't dropping;
// - none for a habit tracked only (#1357): the reason gives today and the week's average.
// The limit counts uses, or the amounts logged (amount.ts); `count` is always the uses.
import type { z } from 'zod'
import type { Benefit, Status } from '../contract.ts'
import { benefitsFor, doseAverage, perDay, toThousandth, unitOf } from '../shared.ts'
import { amountsByDay, defaultAmount, stepOf, tidy, totalsByDay } from './amount.ts'
import { inYouNow } from './decay.ts'
import { addDays, dayRange } from './days.ts'
import { pacingFor } from './pacing.ts'
import { planFor, type PlanInput } from './plan.ts'

export interface EntryRow {
  kind: 'had' | 'waited'
  /** UTC, as toISOString() writes it. */
  at: string
  /** The owner's day. */
  day: string
  /** How much, in the habit's unit; null or missing when not given. */
  amount?: number | null
  /** The product it was had as (#1356); null or missing without one. */
  productId?: number | null
}

export interface HabitInput {
  id: string
  name: string
  plan: PlanInput
  planStart: string
  benefits: z.output<typeof Benefit>[]
  /** The owner's day the habit was added: averages never count days before it. */
  createdDay: string
  /** What the limit counts (uses when missing), the presets and the unit (#443). */
  limitBy?: 'uses' | 'amount'
  presets?: readonly { name: string; amount: number }[]
  amountUnit?: string | null
  /** The owner's half-life for the "in you now" estimate (#1362); none when missing. */
  halfLifeMinutes?: number | null
}

/** An average needs at least this many days of history in its window. */
const MIN_DAYS_FOR_AVERAGE = 3
const WEEK_MS = 7 * 86_400_000

/** The median gap between consecutive uses in the last 7 days, in minutes; null under 2 gaps. */
function usualGap(had: readonly EntryRow[], now: Date): number | null {
  const since = new Date(now.getTime() - WEEK_MS).toISOString()
  const times = had.filter((e) => e.at >= since).map((e) => Date.parse(e.at))
  const gaps = times.slice(1).map((t, i) => (t - (times[i] ?? t)) / 60_000)
  if (gaps.length < 2) return null
  gaps.sort((a, b) => a - b)
  const mid = Math.floor(gaps.length / 2)
  const median =
    gaps.length % 2 === 1 ? (gaps[mid] ?? 0) : ((gaps[mid - 1] ?? 0) + (gaps[mid] ?? 0)) / 2
  return Math.round(median)
}

export function habitStatus(args: {
  habit: HabitInput
  /** The habit's entries since at least 15 days ago and the plan's start, oldest first. */
  entries: readonly EntryRow[]
  now: Date
  today: string
  /** The owner's minute of the day at `now`: 0 at midnight. */
  minuteOfDay: number
  /** The habit's waking window, in minutes after midnight in the owner's day. */
  wake: { start: number; end: number }
}): Omit<z.output<typeof Status>, 'evidence' | 'easing' | 'inspiration'> {
  const { habit, now, today } = args
  const nowIso = now.toISOString()
  const had = args.entries.filter((e) => e.kind === 'had' && e.at <= nowIso)
  // The plan, the averages and the verdict read each day's total: the uses, or the amounts.
  const amounts = { limitBy: habit.limitBy ?? 'uses', presets: habit.presets ?? [] }
  const totals = totalsByDay(had, amounts)
  const hadOn = (day: string) => totals.get(day) ?? 0
  const step = stepOf(amounts)
  const unit = unitOf({ limitBy: amounts.limitBy, amountUnit: habit.amountUnit ?? null })
  // The day's dose total, whatever the limit counts (#1358); none with no unit.
  const amountUnit = habit.amountUnit ?? null
  const doses = amountsByDay(had, { amountUnit, presets: amounts.presets })
  const doseOn = (day: string) => doses?.get(day) ?? 0

  const count = had.filter((e) => e.day === today).length
  const total = hadOn(today)
  const amount = doses === null ? null : doseOn(today)
  // About how much is in the owner now (#1362), from the owner's half-life; a use without an
  // amount counts the default product's default dose, as the dose total does.
  const halfLife = habit.halfLifeMinutes ?? null
  const inYou =
    halfLife === null || amountUnit === null
      ? null
      : inYouNow(
          had.map((e) => ({ at: e.at, amount: e.amount ?? defaultAmount(amounts) })),
          halfLife,
          now,
        )
  const waited = args.entries.filter((e) => e.kind === 'waited' && e.day === today).length
  const plan = planFor(today, habit.planStart, habit.plan, hadOn)
  const last = had.at(-1) ?? null
  const minutesSinceLast =
    last === null ? null : Math.max(0, Math.floor((now.getTime() - Date.parse(last.at)) / 60_000))
  const dayAgo = new Date(now.getTime() - 86_400_000).toISOString()
  const yesterday = addDays(today, -1)
  const sameTimeYesterday = had.filter((e) => e.day === yesterday && e.at <= dayAgo).length

  const average = (from: number, to: number, on = hadOn): number | null => {
    const days = dayRange(addDays(today, from), addDays(today, to)).filter(
      (d) => d >= habit.createdDay,
    )
    if (days.length < MIN_DAYS_FOR_AVERAGE) return null
    return tidy(days.reduce((sum, d) => sum + on(d), 0) / days.length)
  }
  const avg7 = average(-7, -1)
  const prevAvg7 = average(-14, -8)
  // The same days' average of the dose totals (#1366); none with no unit.
  const avg7Amount = doses === null ? null : average(-7, -1, doseOn)

  let verdict: z.output<typeof Status>['verdict']
  let reason: string
  const limit = plan.limit
  if (plan.phase === 'tracking') {
    // Tracking only: no verdict, the numbers plainly; the dose total with a unit (#1358).
    verdict = null
    // A dose to a thousandth, as the body and the daily line read it (a tenth shows 0.04 as 0);
    // its average to a tenth, a thousandth only under 1 (doseAverage).
    const shown =
      amount === null
        ? { today: total, week: avg7, unit, fig: perDay, avg: perDay }
        : {
            today: amount,
            week: avg7Amount,
            unit: ` ${amountUnit ?? ''}`,
            fig: toThousandth,
            avg: doseAverage,
          }
    const week =
      shown.week === null ? '' : `; ${shown.avg(shown.week)}${shown.unit} a day this week`
    reason = `Tracking only: ${shown.fig(shown.today)}${shown.unit} today${week}.`
  } else if (plan.phase === 'measuring' || limit === null) {
    verdict = 'measuring'
    reason = `Measuring your usual amount: day ${String(plan.measuringDay ?? 1)} of 7. Your first daily limit comes from this week's average.`
  } else if (tidy(total + step) > limit) {
    // In uses mode this is count >= limit: one more goes over.
    verdict = 'excessive'
    reason =
      total > limit
        ? `${perDay(total - limit)}${unit} over today's limit of ${String(limit)}${unit}.`
        : limit === 0
          ? "Today's limit is 0, so one now goes over it."
          : total === limit
            ? `You're at today's limit of ${String(limit)}${unit}: one more goes over.`
            : `You're at ${perDay(total)} of ${String(limit)}${unit} today: one more goes over.`
  } else if (avg7 !== null && prevAvg7 !== null && avg7 < prevAvg7) {
    verdict = 'cutting-down'
    reason = `${perDay(total)} of ${String(limit)}${unit} today, and your daily average is down to ${perDay(avg7)} from ${perDay(prevAvg7)} the week before.`
  } else {
    verdict = 'moderation'
    const avg = avg7 === null ? '' : `, averaging ${perDay(avg7)} a day`
    // Not down, so up or the same: say which, as the averages read (#902).
    const flat =
      avg7 === null || prevAvg7 === null
        ? ''
        : perDay(avg7) === perDay(prevAvg7)
          ? " That's the same as the week before."
          : ` That's up from ${perDay(prevAvg7)} the week before.`
    reason = `${perDay(total)} of ${String(limit)}${unit} today${avg}.${flat}`
  }

  const usualGapMinutes = usualGap(had, now)
  return {
    habitId: habit.id,
    name: habit.name,
    today,
    count,
    waited,
    plan,
    lastAt: last?.at ?? null,
    minutesSinceLast,
    usualGapMinutes,
    sameTimeYesterday,
    avg7,
    prevAvg7,
    avg7Amount,
    verdict,
    reason,
    pacing: pacingFor({
      phase: plan.phase,
      limit,
      count,
      avg7,
      prevAvg7,
      usualGapMinutes,
      minutesSinceLast,
      minuteOfDay: args.minuteOfDay,
      wake: args.wake,
      total,
      step,
      unit,
    }),
    total,
    amount,
    inYou,
    limitBy: amounts.limitBy,
    amountUnit: habit.amountUnit ?? null,
    benefits: benefitsFor(habit.benefits, minutesSinceLast),
  }
}
