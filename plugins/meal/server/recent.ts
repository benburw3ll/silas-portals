// meal.recent: what the widget's History tab shows. Four weeks of days, Monday first, from the
// ended days' records, plus a few of meal.history's stats over the same weeks, what was trained,
// the Weight portal's weigh-ins and the WHOOP portal's recovery, strain and sleep (both through
// core, `uses`). No AI; no value from either portal reaches a log line.
import type { PluginContext } from '@silas/sdk'
import { z } from 'zod'
import { DAYS, type Extra, type Recent } from '../contract.ts'
import { isRestName } from '../muscles.ts'
import { offPlanWeeks } from './extras.ts'
import { historyStats } from './stats.ts'
import { addDays, mondayOf, optionalForPerfect, weekdayOf, type Entry, type Tick } from './week.ts'

const WEEKS = 4
const LATELY = 5

const Logged = z.object({
  date: z
    .string()
    .transform((d) => d.slice(0, 10))
    .pipe(z.iso.date()),
  perfect: z.boolean().catch(false),
  dueCount: z.number().catch(0),
  doneCount: z.number().catch(0),
  missed: z.array(z.string()).catch([]),
  trained: z.array(z.string()).catch([]),
})

/** The four weeks' first day: the Monday three weeks before the week of `today`. */
export const recentFrom = (today: string): string => addDays(mondayOf(today), -7 * (WEEKS - 1))

/** Weight's weigh-ins in its unit, by date. */
export interface WeighIns {
  unit: 'kg' | 'lb'
  byDate: ReadonlyMap<string, number>
}

/** What Meal reads of weight.history's answer; the rest is ignored. */
const WeightHistory = z.looseObject({
  unit: z.enum(['kg', 'lb']),
  entries: z.array(z.object({ date: z.string(), weight: z.number() })).optional(),
})

/**
 * Weight's weigh-ins from `from` to `to`, through core (`uses`), in the unit its answer gives;
 * null when the Weight portal is off or can't be read. Weekly averages (Weight's answer over 90
 * weigh-ins, which four weeks never hold) count as none.
 */
export async function weighInsOf(
  ctx: PluginContext,
  from: string,
  to: string,
): Promise<WeighIns | null> {
  try {
    const h = await ctx.call('weight.history', { from, to }, { output: WeightHistory })
    const byDate = new Map<string, number>()
    for (const e of h.entries ?? []) byDate.set(e.date.slice(0, 10), e.weight)
    return { unit: h.unit, byDate }
  } catch {
    // Weight off, disabled for this home or failing: never an error here, and never logged
    // with its message, which may carry values.
    ctx.log.debug({ state: 'unavailable' }, 'weight history for the calendar')
    return null
  }
}

/** A day's recovery %, day strain, hours slept and sleep performance % from WHOOP. */
export interface WhoopDay {
  recovery: number | null
  strain: number | null
  sleepHours: number | null
  sleepPct: number | null
}

const NO_SCORES: WhoopDay = { recovery: null, strain: null, sleepHours: null, sleepPct: null }

/** What Meal reads of whoop.days's answer; the rest is ignored, a number it lacks is null. */
const score = z.number().nullable().catch(null)
const WhoopDays = z.looseObject({
  days: z.array(
    z.looseObject({
      date: z.string(),
      recovery: score,
      strain: score,
      sleepHours: score,
      sleepPct: score,
    }),
  ),
})

/**
 * WHOOP's days from `from` to `to` in one call through core (`uses`), by date; null when the WHOOP
 * portal is off, not connected or can't be read.
 */
export async function whoopDaysOf(
  ctx: PluginContext,
  from: string,
  to: string,
): Promise<ReadonlyMap<string, WhoopDay> | null> {
  try {
    const w = await ctx.call('whoop.days', { from, to }, { output: WhoopDays })
    const byDate = new Map<string, WhoopDay>()
    for (const d of w.days) {
      const { recovery, strain, sleepHours, sleepPct } = d
      byDate.set(d.date.slice(0, 10), { recovery, strain, sleepHours, sleepPct })
    }
    return byDate
  } catch {
    // WHOOP off, disabled for this home, not signed in or failing: never an error here, and
    // never logged with its message, which may carry values.
    ctx.log.debug({ state: 'unavailable' }, 'WHOOP days for the calendar')
    return null
  }
}

/**
 * The split days trained over `days`, in the split's order with rest days last and names the
 * split no longer has after them (most days first): how many days each, and the last one's date.
 */
function trainingOf(
  days: readonly { date: string; trained: readonly string[] }[],
  split: readonly string[],
): Recent['training'] {
  const seen = new Map<string, { days: number; last: string }>()
  for (const d of days) {
    for (const name of new Set(d.trained)) {
      const s = seen.get(name)
      if (s === undefined) seen.set(name, { days: 1, last: d.date })
      else seen.set(name, { days: s.days + 1, last: d.date > s.last ? d.date : s.last })
    }
  }
  const rank = (name: string): number => {
    if (isRestName(name)) return split.length + 1
    const at = split.indexOf(name)
    return at < 0 ? split.length + 2 : at
  }
  return [...seen.entries()]
    .sort(
      ([a, x], [b, y]) =>
        rank(a) - rank(b) || y.days - x.days || y.last.localeCompare(x.last) || a.localeCompare(b),
    )
    .map(([name, s]) => ({ split: name, days: s.days, last: s.last }))
}

export function recentOf(input: {
  /** The meal day in progress. */
  today: string
  records: readonly unknown[]
  /** What's due on it, and its ticks, for its live count. */
  due: readonly Entry[]
  ticks: ReadonlyMap<string, Tick>
  /** What is logged as trained on it so far. */
  trained: readonly string[]
  /** The plan's split, in order: the training summary's order. */
  split: readonly string[]
  /** The fail days' dates: a past one shows as a fail day, logged or not. */
  failed: ReadonlySet<string>
  /**
   * The training put right on past days with no record (meal_training), by date: such a day shows
   * it and stays not tracked for food. A day with a record shows the record's.
   */
  training: ReadonlyMap<string, readonly string[]>
  /** Weight's weigh-ins over the four weeks; null when Weight is off or can't be read. */
  weighIns: WeighIns | null
  /** WHOOP's days over the four weeks, by date; null when WHOOP is off or can't be read. */
  whoop: ReadonlyMap<string, WhoopDay> | null
  /** The extra food logged over the four weeks, by meal day (meal_extras). */
  extras?: ReadonlyMap<string, readonly Extra[]>
  /** The days a cheat meal excuses, which the best run steps over. */
  excused?: ReadonlySet<string>
}): Recent {
  const { today } = input
  const first = recentFrom(today)
  // A day ended twice counts once, with its last record.
  const byDate = new Map<string, z.output<typeof Logged>>()
  for (const raw of input.records) {
    const r = Logged.safeParse(raw)
    if (r.success && r.data.date >= first && r.data.date < today) byDate.set(r.data.date, r.data)
  }
  const weightOn = (date: string) => input.weighIns?.byDate.get(date) ?? null
  const scoresOn = (date: string): WhoopDay => ({ ...(input.whoop?.get(date) ?? NO_SCORES) })
  const extrasOn = (date: string): Extra[] => [...(input.extras?.get(date) ?? [])]
  const need = input.due.filter((e) => !optionalForPerfect(e))
  const days = Array.from({ length: WEEKS * DAYS.length }, (_, i) => {
    const date = addDays(first, i)
    const day = weekdayOf(date)
    if (date === today) {
      const done = need.filter((e) => input.ticks.get(e.id)?.done === true).length
      return {
        date,
        day,
        state: 'today' as const,
        done,
        due: need.length,
        trained: [...input.trained],
        missed: [],
        weight: weightOn(date),
        ...scoresOn(date),
        extras: extrasOn(date),
      }
    }
    if (date > today) {
      const none = { done: null, due: null, trained: [], missed: [], weight: null, extras: [] }
      return { date, day, state: 'future' as const, ...none, ...NO_SCORES }
    }
    const r = byDate.get(date)
    const kept = {
      trained: [...(r === undefined ? (input.training.get(date) ?? []) : r.trained)],
      missed: [...(r?.missed ?? [])],
      weight: weightOn(date),
      ...scoresOn(date),
      extras: extrasOn(date),
    }
    if (input.failed.has(date)) {
      const counts = { done: r?.doneCount ?? null, due: r?.dueCount ?? null }
      return { date, day, state: 'failed' as const, ...counts, ...kept }
    }
    if (r === undefined) {
      return { date, day, state: 'untracked' as const, done: null, due: null, ...kept }
    }
    const state = r.perfect ? 'perfect' : r.doneCount > 0 ? 'partial' : 'missed'
    return { date, day, state, done: r.doneCount, due: r.dueCount, ...kept } as const
  })
  // The records only: a day whose training was put right without one is no logged day here.
  const stats = historyStats(input.records, first, addDays(today, -1), input.excused)
  // From the weekdays' counts, which hold every day's non-optional items: `items` is cut at 60
  // and to the tool result's size, so a long plan's oldest items would drop out of the share.
  const due = stats.weekdays.reduce((n, w) => n + w.due, 0)
  const done = stats.weekdays.reduce((n, w) => n + w.done, 0)
  return {
    today,
    days,
    weightUnit: input.weighIns?.unit ?? null,
    training: trainingOf(days, input.split),
    weeks: offPlanWeeks(
      first,
      today,
      days.flatMap((d) => d.extras.map((e) => ({ day: d.date, cheat: e.cheat, kcal: e.kcal }))),
      input.weighIns?.byDate ?? null,
    ),
    perfectDays: stats.perfectDays,
    bestStreak: stats.bestStreak,
    donePct: due === 0 ? null : Math.round((done / due) * 100),
    missedMost: stats.missedMost.slice(0, 3),
    lately: [...byDate.values()]
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, LATELY)
      .map((r) => ({
        date: r.date,
        day: weekdayOf(r.date),
        perfect: r.perfect,
        done: r.doneCount,
        due: r.dueCount,
        missed: r.missed,
      })),
  }
}
