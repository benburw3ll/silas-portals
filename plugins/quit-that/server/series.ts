// Quit That's graphs (quit-that.series), built from the day rows and the entries alone: no ctx and
// no clock here, so "today" and the owner's time zone come in from the caller.
// - days: the last 30 or 90 owner's days, oldest first, each with its 7-day average; days before
//   the habit was added are empty (null), never 0;
// - trend: a least-squares line through those averages, and the day it would reach the goal;
// - hours: uses and urges waited out per hour of the owner's day;
// - products: each product's uses and dose total over the range (#1358), largest first.
import type { z } from 'zod'
import type { Series } from '../contract.ts'
import { tidy } from './amount.ts'
import { addDays, hourOf } from './days.ts'
import type { EntryRow } from './pattern.ts'

type SeriesOut = z.output<typeof Series>
type SeriesDay = SeriesOut['days'][number]

/** One day's counts and limit, as daysOf() in server/index.ts gives them. */
export interface DayRow {
  day: string
  had: number
  waited: number
  limit: number | null
  /** The day's total: the amount when the limit counts it (#443), else the uses. */
  total?: number
  /** The day's dose total (#1358); null or missing with no unit. */
  amount?: number | null
}

/** The mean of `value` over `week`, or null with under MIN_DAYS_FOR_AVERAGE days. */
function meanOf(week: readonly DayRow[], value: (w: DayRow) => number): number | null {
  return week.length < MIN_DAYS_FOR_AVERAGE
    ? null
    : week.reduce((sum, w) => sum + value(w), 0) / week.length
}

/** A 7-day average is this day and the 6 before it. */
const AVG_DAYS = 7
/** An average needs this many non-empty days in its window (the rule pattern.ts uses). */
const MIN_DAYS_FOR_AVERAGE = 3
/** A trend needs this many averages. */
const MIN_TREND_POINTS = 7
/** How far ahead a goal day is still given. */
const MAX_GOAL_DAYS = 365
/** A slope closer to 0 than this is flat: float noise from equal averages isn't "falling". */
const FLAT = 1e-9

/** The first day of rows a range needs: its own days plus the 6 before, for the first averages. */
export const seriesFrom = (today: string, count: number): string =>
  addDays(today, -(count - 1) - (AVG_DAYS - 1))

/**
 * The last `count` days of `rows` (oldest first, ending today) with their 7-day averages. `rows`
 * may start earlier, so the first days' averages see their week; days before `createdDay` are empty.
 */
export function seriesDays(
  rows: readonly DayRow[],
  createdDay: string,
  count: number,
): SeriesDay[] {
  const days = rows.map((r, i): SeriesDay => {
    if (r.day < createdDay) {
      const empty = { had: null, waited: null, total: null, avg7: null }
      return { day: r.day, ...empty, limit: r.limit, amount: null, avg7Amount: null }
    }
    const week = rows
      .slice(Math.max(0, i - (AVG_DAYS - 1)), i + 1)
      .filter((w) => w.day >= createdDay)
    const avg7 = meanOf(week, (w) => w.total ?? w.had)
    const total = r.total ?? r.had
    // The dose total and its average (#1358), for a habit with a unit only.
    const amount = r.amount ?? null
    const avg7Amount = amount === null ? null : meanOf(week, (w) => w.amount ?? 0)
    return {
      day: r.day,
      had: r.had,
      waited: r.waited,
      limit: r.limit,
      total,
      avg7,
      amount,
      avg7Amount,
    }
  })
  return days.slice(-count)
}

/**
 * Each product's uses and dose total over entries on days `from` to `to` (#1358), largest dose
 * first, then most uses: only uses logged with a product. `names` holds every product's name,
 * archived ones too.
 */
export function productTotals(
  entries: readonly EntryRow[],
  names: ReadonlyMap<number, string>,
  from: string,
  to: string,
): SeriesOut['products'] {
  const totals = new Map<number, { uses: number; amount: number }>()
  for (const e of entries) {
    if (e.kind !== 'had' || e.productId == null || e.day < from || e.day > to) continue
    const t = totals.get(e.productId) ?? { uses: 0, amount: 0 }
    totals.set(e.productId, { uses: t.uses + 1, amount: tidy(t.amount + (e.amount ?? 0)) })
  }
  return [...totals]
    .map(([productId, t]) => ({ productId, name: names.get(productId) ?? '', ...t }))
    .sort((a, b) => b.amount - a.amount || b.uses - a.uses)
}

/**
 * A least-squares line through the non-empty averages of `days` (the last is today). Falling when
 * its slope is below 0; then `goalOn` is the first day from today the line is at or under the goal,
 * when that is within a year. A habit tracked only (#1357) has no goal: the line still says
 * whether the average falls, and `goalOn` is null.
 */
export function trendOf(
  days: readonly SeriesDay[],
  goal: number | null,
  // The averages the line goes through: the totals' by default, the doses' for #1366.
  avgOf: (d: SeriesDay) => number | null = (d) => d.avg7,
): SeriesOut['trend'] {
  const flat: SeriesOut['trend'] = { falling: false, perDay: null, goal, goalOn: null }
  const points = days.flatMap((d, x) => {
    const y = avgOf(d)
    return y === null ? [] : [{ x, y }]
  })
  const today = days.at(-1)?.day
  if (points.length < MIN_TREND_POINTS || today === undefined) return flat
  const n = points.length
  const mx = points.reduce((s, p) => s + p.x, 0) / n
  const my = points.reduce((s, p) => s + p.y, 0) / n
  const sxx = points.reduce((s, p) => s + (p.x - mx) ** 2, 0)
  const sxy = points.reduce((s, p) => s + (p.x - mx) * (p.y - my), 0)
  const raw = sxx === 0 ? 0 : sxy / sxx
  const slope = Math.abs(raw) < FLAT ? 0 : raw
  if (slope >= 0) return { ...flat, perDay: slope }
  if (goal === null) return { falling: true, perDay: slope, goal, goalOn: null }
  const atToday = my + slope * (days.length - 1 - mx)
  const ahead = atToday <= goal ? 0 : Math.ceil((atToday - goal) / -slope)
  return {
    falling: true,
    perDay: slope,
    goal,
    goalOn: ahead <= MAX_GOAL_DAYS ? addDays(today, ahead) : null,
  }
}

/** Uses and urges waited out per hour of the owner's day, for entries on days `from` to `to`. */
export function hoursOf(
  entries: readonly EntryRow[],
  from: string,
  to: string,
  timeZone: string,
): SeriesOut['hours'] {
  const had = Array.from({ length: 24 }, () => 0)
  const waited = Array.from({ length: 24 }, () => 0)
  for (const e of entries) {
    if (e.day < from || e.day > to) continue
    const counts = e.kind === 'had' ? had : waited
    const h = hourOf(e.at, timeZone)
    counts[h] = (counts[h] ?? 0) + 1
  }
  return { had, waited }
}

/**
 * The whole series. `rows` run from seriesFrom(today, count) to today; `entries` are the habit's
 * from at least the range's first day. Hours count only the days the bars show (not empty ones).
 */
export function buildSeries(args: {
  habitId: string
  rows: readonly DayRow[]
  entries: readonly EntryRow[]
  createdDay: string
  today: string
  count: number
  /** The plan's goal; null for a habit tracked only. */
  goal: number | null
  timeZone: string
  /** Every product's name, by id, archived ones too (#1358); none leaves `products` empty. */
  productNames?: ReadonlyMap<number, string>
  /**
   * For a habit with a unit (#1366): the goal the dose trend heads to, null when the limit
   * doesn't count the dose; left out or null with no unit, so no dose trend.
   */
  amount?: { goal: number | null } | null
}): SeriesOut {
  const days = seriesDays(args.rows, args.createdDay, args.count)
  const first = addDays(args.today, -(args.count - 1))
  const from = first > args.createdDay ? first : args.createdDay
  const names = args.productNames
  const amount = args.amount ?? null
  return {
    habitId: args.habitId,
    days,
    trend: trendOf(days, args.goal),
    amountTrend: amount === null ? null : trendOf(days, amount.goal, (d) => d.avg7Amount),
    hours: hoursOf(args.entries, from, args.today, args.timeZone),
    products: names === undefined ? [] : productTotals(args.entries, names, from, args.today),
  }
}
