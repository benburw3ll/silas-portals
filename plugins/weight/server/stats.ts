// What the Weight widget and the assistant see, worked out the way v0.1 does it: the hub's
// weightHistory() for weight.history, and the widget's Refresh/DrawStats/DrawWeeks/DrawHeat for
// the dashboard. Rows are stored in lbs (v0.1's file); values are shown in the owner's unit.
import type { z } from 'zod'
import type { Dashboard, Goal, History } from '../contract.ts'
import type { WeightRow } from './csv.ts'

export type Unit = 'kg' | 'lb'
/** The goal as stored: in lbs, with where the owner stood when it was set (null with no weigh-in). */
export interface GoalRow {
  lbs: number
  fromLbs: number | null
}

export const KG_PER_LB = 0.45359237
/** One decimal, the way v0.1's hub rounds (JavaScript's Math.round). */
export const r1 = (v: number): number => Math.round(v * 10) / 10

/** A stored weight in the owner's unit: lbs as stored, kg to one decimal. */
export const toUnit = (lbs: number, unit: Unit): number =>
  unit === 'lb' ? lbs : r1(lbs * KG_PER_LB)
/** A weight in the owner's unit, as lbs to one decimal for the log. */
export const toLbs = (weight: number, unit: Unit): number =>
  r1(unit === 'lb' ? weight : weight / KG_PER_LB)

const MS_PER_DAY = 86_400_000
const utc = (day: string) => Date.parse(`${day}T00:00:00Z`)
export const addDays = (day: string, n: number): string =>
  new Date(utc(day) + n * MS_PER_DAY).toISOString().slice(0, 10)
const daysBetween = (from: string, to: string) => Math.round((utc(to) - utc(from)) / MS_PER_DAY)
/** The Monday of the day's week, as v0.1 groups weeks. */
export const weekOf = (day: string): string =>
  addDays(day, -((new Date(utc(day)).getUTCDay() + 6) % 7))

const point = (r: WeightRow, unit: Unit) => ({ date: r.day, weight: toUnit(r.lbs, unit) })
const mean = (vs: readonly number[]) => vs.reduce((a, b) => a + b, 0) / vs.length

/**
 * The 7-day rolling average: the mean of the weigh-ins in the 7 days ending `today`, in the
 * owner's unit to one decimal, and how many there are. Null when those days have none.
 */
export function average7(
  rows: readonly WeightRow[],
  today: string,
  unit: Unit,
): { weight: number; n: number } | null {
  const from = addDays(today, -6)
  const vs = rows.filter((r) => r.day >= from && r.day <= today).map((r) => r.lbs)
  return vs.length === 0 ? null : { weight: r1(toUnit(mean(vs), unit)), n: vs.length }
}

/**
 * The 7-day average, and how far it moved from the 7 days before (#1145); each left out when its
 * days have no weigh-in.
 */
export function average7Change(
  rows: readonly WeightRow[],
  today: string,
  unit: Unit,
): { avg7?: number; avg7Change?: number } {
  const now = average7(rows, today, unit)
  if (now === null) return {}
  const before = average7(rows, addDays(today, -7), unit)
  return {
    avg7: now.weight,
    ...(before === null ? {} : { avg7Change: r1(now.weight - before.weight) }),
  }
}

/** Days in a row with a weigh-in, up to today, or up to yesterday when today has none yet. */
export function streakOf(rows: readonly WeightRow[], today: string): number {
  const days = new Set(rows.map((r) => r.day))
  let day = days.has(today) ? today : addDays(today, -1)
  let streak = 0
  while (days.has(day)) {
    streak++
    day = addDays(day, -1)
  }
  return streak
}

/**
 * The goal in the owner's unit and how far the 7-day average is from it (the latest weigh-in
 * when the last 7 days have none). It is reached once the measure is at the goal or past it,
 * on the side the goal was set from: down from a higher weight, up from a lower one. A goal set
 * before any weigh-in has no side, and is reached only at the goal itself.
 */
export function goalOf(
  goal: GoalRow | null,
  rows: readonly WeightRow[],
  today: string,
  unit: Unit,
): z.input<typeof Goal> | null {
  if (goal === null) return null
  const weight = toUnit(goal.lbs, unit)
  const toward = goal.fromLbs === null ? null : goal.fromLbs >= goal.lbs ? 'down' : 'up'
  const last = rows.at(-1)
  const measured =
    average7(rows, today, unit)?.weight ?? (last === undefined ? null : toUnit(last.lbs, unit))
  if (measured === null) return { weight, toGo: null, reached: false, toward }
  const diff = r1(measured - weight)
  const reached =
    goal.fromLbs === null ? diff === 0 : goal.fromLbs >= goal.lbs ? diff <= 0 : diff >= 0
  return { weight, toGo: reached ? 0 : Math.abs(diff), reached, toward }
}

/** weight.history: the hub's weightHistory(), with the owner's unit for its lbs. */
export function history(
  all: readonly WeightRow[],
  opts: {
    from?: string | undefined
    to?: string | undefined
    today: string
    unit: Unit
    goal?: GoalRow | null
  },
): z.input<typeof History> {
  const { unit } = opts
  const goal = goalOf(opts.goal ?? null, all, opts.today, unit)
  if (all.length === 0) {
    return {
      unit,
      count: 0,
      message: 'No weigh-ins logged yet.',
      ...(goal === null ? {} : { goal }),
    }
  }
  const avg7 = average7(all, opts.today, unit)
  const to = opts.to ?? opts.today
  const from = opts.from ?? addDays(to, -30)
  const sel = all.filter((r) => r.day >= from && r.day <= to)
  const before = all.filter((r) => r.day < from).at(-1)
  const first = all[0]
  const latest = all.at(-1)
  const out: z.input<typeof History> = {
    unit,
    range: { from, to },
    count: sel.length,
    ...(avg7 === null ? {} : { avg7: avg7.weight }),
    ...(goal === null ? {} : { goal }),
    ...(first !== undefined && latest !== undefined
      ? {
          wholeLog: { entries: all.length, first: point(first, unit), latest: point(latest, unit) },
        }
      : {}),
  }
  const start = sel[0]
  const end = sel.at(-1)
  if (start !== undefined && end !== undefined) {
    const vs = sel.map((r) => toUnit(r.lbs, unit))
    Object.assign(out, {
      start: point(start, unit),
      end: point(end, unit),
      change: r1(toUnit(end.lbs, unit) - toUnit(start.lbs, unit)),
      min: Math.min(...vs),
      max: Math.max(...vs),
      avg: r1(mean(vs)),
    })
  }
  if (before !== undefined) out.lastBeforeRange = point(before, unit)
  if (sel.length <= 90) out.entries = sel.map((r) => point(r, unit))
  else {
    const weeks = new Map<string, number[]>()
    for (const r of sel) weeks.set(weekOf(r.day), [...(weeks.get(weekOf(r.day)) ?? []), r.lbs])
    out.weeklyAvg = [...weeks].map(([w, vs]) => ({
      weekOf: w,
      avg: r1(toUnit(mean(vs), unit)),
      n: vs.length,
    }))
  }
  return out
}

/** The trailing average over weigh-ins less than 7 days older, as v0.1's Refresh works it out. */
export function trailingAverage(rows: readonly WeightRow[]): number[] {
  const out: number[] = []
  let j = 0
  let sum = 0
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (row === undefined) continue
    sum += row.lbs
    while (daysBetween(rows[j]?.day ?? row.day, row.day) >= 7) {
      sum -= rows[j]?.lbs ?? 0
      j++
    }
    out.push(sum / (i - j + 1))
  }
  return out
}

/** v0.1's ValAtOrBefore: the last weigh-in on or before the day. */
const atOrBefore = (rows: readonly WeightRow[], day: string) =>
  rows.filter((r) => r.day <= day).at(-1)

/**
 * A change's base (#1434): the last weigh-in on or before `days` before the latest, unless it is
 * more than `most` days before it. After a gap the change would compare across weeks, so there is
 * none, and its tile says it needs more days.
 */
const baseOf = (rows: readonly WeightRow[], last: WeightRow, days: number, most: number) => {
  const base = atOrBefore(rows, addDays(last.day, -days))
  return base !== undefined && daysBetween(base.day, last.day) <= most ? base : undefined
}

type DashboardData = Omit<z.input<typeof Dashboard>, 'updatedAt'>

/** Everything the widget draws; the plugin adds updatedAt. */
export function dashboard(
  rows: readonly WeightRow[],
  opts: {
    today: string
    unit: Unit
    loggedAtUtc: (row: WeightRow) => string | null
    goal?: GoalRow | null
  },
): DashboardData {
  const { today, unit } = opts
  const avg = trailingAverage(rows)
  const last = rows.at(-1)
  const delta = (base: WeightRow | undefined) =>
    base === undefined || last === undefined || base === last
      ? null
      : { delta: r1(toUnit(last.lbs, unit) - toUnit(base.lbs, unit)), from: point(base, unit) }

  const monday = weekOf(today)
  const weeks = Array.from({ length: 12 }, (_, i) => {
    const start = addDays(monday, -7 * (11 - i))
    const vs = rows.filter((r) => r.day >= start && daysBetween(start, r.day) < 7).map((r) => r.lbs)
    return { start, avg: vs.length === 0 ? null : r1(toUnit(mean(vs), unit)), n: vs.length }
  })

  const gridStart = addDays(monday, -77)
  const shown = daysBetween(gridStart, today) + 1
  const logged = rows.filter((r) => r.day >= gridStart && r.day <= today).length

  const todayRow = rows.find((r) => r.day === today)
  return {
    unit,
    today,
    todayEntry:
      todayRow === undefined
        ? null
        : { weight: toUnit(todayRow.lbs, unit), loggedAt: opts.loggedAtUtc(todayRow) },
    series: rows.map((r, i) => ({ ...point(r, unit), avg7: toUnit(avg[i] ?? r.lbs, unit) })),
    current: last === undefined ? null : point(last, unit),
    avg7: average7(rows, today, unit),
    goal: goalOf(opts.goal ?? null, rows, today, unit),
    change7: last === undefined ? null : delta(baseOf(rows, last, 7, 10)),
    change30: last === undefined ? null : delta(baseOf(rows, last, 30, 37)),
    sinceStart: delta(rows[0]),
    weeks,
    streak: streakOf(rows, today),
    logged: { days: logged, of: shown },
  }
}
