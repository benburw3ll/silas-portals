// Quit That's graphs (quit-that.series), built from the day rows and the entries alone: no ctx and
// no clock here, so "today" and the owner's time zone come in from the caller.
// - days: the last 30 or 90 owner's days, oldest first, each with its 7-day average; days before
//   the habit was added are empty (null), never 0;
// - trend: a least-squares line through those averages, and the day it would reach the goal;
// - hours: uses and urges waited out per hour of the owner's day.
import type { z } from 'zod'
import type { Series } from '../contract.ts'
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
      return { day: r.day, had: null, waited: null, limit: r.limit, total: null, avg7: null }
    }
    const week = rows
      .slice(Math.max(0, i - (AVG_DAYS - 1)), i + 1)
      .filter((w) => w.day >= createdDay)
    const avg7 =
      week.length < MIN_DAYS_FOR_AVERAGE
        ? null
        : week.reduce((sum, w) => sum + (w.total ?? w.had), 0) / week.length
    const total = r.total ?? r.had
    return { day: r.day, had: r.had, waited: r.waited, limit: r.limit, total, avg7 }
  })
  return days.slice(-count)
}

/**
 * A least-squares line through the non-empty averages of `days` (the last is today). Falling when
 * its slope is below 0; then `goalOn` is the first day from today the line is at or under the goal,
 * when that is within a year. A habit tracked only (#1357) has no goal: the line still says
 * whether the average falls, and `goalOn` is null.
 */
export function trendOf(days: readonly SeriesDay[], goal: number | null): SeriesOut['trend'] {
  const flat: SeriesOut['trend'] = { falling: false, perDay: null, goal, goalOn: null }
  const points = days.flatMap((d, x) => (d.avg7 === null ? [] : [{ x, y: d.avg7 }]))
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
}): SeriesOut {
  const days = seriesDays(args.rows, args.createdDay, args.count)
  const first = addDays(args.today, -(args.count - 1))
  const from = first > args.createdDay ? first : args.createdDay
  return {
    habitId: args.habitId,
    days,
    trend: trendOf(days, args.goal),
    hours: hoursOf(args.entries, from, args.today, args.timeZone),
  }
}
