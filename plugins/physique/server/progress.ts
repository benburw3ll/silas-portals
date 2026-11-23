// Body change over time (#942), in numbers: the weeks (Monday to Sunday, by the owner's days)
// from the check-ins and the Weight portal's weigh-ins, the change over each of PROGRESS_SPANS and
// since the first week, and one deterministic trend line. The functions above the loader are
// pure, so they run on synthetic data; loadProgress() reads the tables and Weight's history.
import { MAX_DAILY_LINE_CHARS, type PluginContext } from '@silas/sdk'
import { asc, desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import {
  CATEGORIES,
  PROGRESS_SPANS,
  ProgressRead,
  type ProgressChangeT,
  type ProgressReadT,
  type ProgressT,
  type ProgressWeekT,
} from '../contract.ts'
import { signed, signedPerWeek } from '../format.ts'
import { kindOf, photosOf, type Entry } from './files.ts'
import { checkins, progressReads, settings } from './schema.ts'

export type Unit = 'kg' | 'lb'

/** As the Weight portal converts its lbs (plugins/weight/server/stats.ts). */
const KG_PER_LB = 0.45359237
const DAY_MS = 86_400_000
/** How many weeks physique.progress shows when not asked for a number. */
export const DEFAULT_PROGRESS_WEEKS = 12
/** How many earlier reads physique.progress gives. */
const MAX_EARLIER_READS = 12
const SETTINGS_ROW = 1

const round1 = (v: number) => Math.round(v * 10) / 10
const round2 = (v: number) => Math.round(v * 100) / 100

const dayNumber = (day: string): number => {
  const [y = 1970, m = 1, d = 1] = day.split('-').map(Number)
  return Date.UTC(y, m - 1, d)
}
const dayOfNumber = (n: number): string => new Date(n).toISOString().slice(0, 10)

/** A day (YYYY-MM-DD) plus `n` days. */
export const addDays = (day: string, n: number): string => dayOfNumber(dayNumber(day) + n * DAY_MS)

/** The Monday that starts a day's week. The day is already the owner's, so no zone is needed. */
export function weekStart(day: string): string {
  const weekday = (new Date(dayNumber(day)).getUTCDay() + 6) % 7
  return addDays(day, -weekday)
}

const weeksBetween = (from: string, to: string): number =>
  Math.round((dayNumber(to) - dayNumber(from)) / (7 * DAY_MS))

/** A weight stored in lbs, in the owner's unit, unrounded. */
export const lbsTo = (lbs: number, unit: Unit): number => (unit === 'lb' ? lbs : lbs * KG_PER_LB)

/** A check-in as the weeks need it, its weight in lbs as stored. */
export interface ProgressCheckin {
  index: number
  /** The owner's day, YYYY-MM-DD. */
  date: string
  lbs: number | null
  /** By category, only once judged. */
  scores: Record<string, number> | null
  photos: number
}

/**
 * A weigh-in from the Weight portal in the owner's unit: one day's, or (over 90 of them) one of
 * Weight's weekly averages, dated by its Monday and counting `n` weigh-ins.
 */
export interface WeighIn {
  date: string
  weight: number
  n: number
}

/** A stored check-in entry (v0.1's JSON) as the weeks read it. */
export function checkinOf(e: Entry, index: number): ProgressCheckin {
  const raw = e.scores !== null && typeof e.scores === 'object' ? (e.scores as Entry) : null
  const scores = Object.fromEntries(
    CATEGORIES.flatMap((c) => (typeof raw?.[c] === 'number' ? [[c, raw[c]]] : [])),
  ) as Record<string, number>
  return {
    index,
    date: typeof e.date === 'string' ? e.date.slice(0, 10) : '',
    lbs: typeof e.weight === 'number' ? e.weight : null,
    scores: Object.keys(scores).length === 0 ? null : scores,
    photos: photosOf(e).length,
  }
}

/** Oldest first: by day, then by index for two on one day. */
export const byDate = (a: ProgressCheckin, b: ProgressCheckin): number =>
  a.date.localeCompare(b.date) || a.index - b.index

/**
 * Every week from the first with data (a check-in or a weigh-in) to the newest with data, oldest
 * first, the empty weeks between included. Nothing after `asOf` counts. A week's weight is the
 * average of Weight's weigh-ins in it, else of its check-ins' weights; null with neither.
 */
export function buildWeeks(args: {
  checkins: readonly ProgressCheckin[]
  /** Null when the Weight portal is off or could not be read. */
  weighIns: readonly WeighIn[] | null
  unit: Unit
  asOf: string
}): ProgressWeekT[] {
  const { unit, asOf } = args
  const cs = args.checkins.filter((c) => c.date !== '' && c.date <= asOf).sort(byDate)
  const ws = (args.weighIns ?? []).filter((w) => w.date <= asOf && w.n > 0)
  const mondays = [...cs.map((c) => weekStart(c.date)), ...ws.map((w) => weekStart(w.date))]
  if (mondays.length === 0) return []
  mondays.sort()
  const first = mondays[0] ?? ''
  const last = mondays.at(-1) ?? ''
  const weeks: ProgressWeekT[] = []
  for (let monday = first; monday <= last; monday = addDays(monday, 7)) {
    const inWeek = (day: string) => weekStart(day) === monday
    const weekCheckins = cs.filter((c) => inWeek(c.date))
    const weekWeighIns = ws.filter((w) => inWeek(w.date))
    let weight: number | null = null
    let count = 0
    if (weekWeighIns.length > 0) {
      count = weekWeighIns.reduce((n, w) => n + w.n, 0)
      weight = round1(weekWeighIns.reduce((s, w) => s + w.weight * w.n, 0) / count)
    } else {
      const lbs = weekCheckins.flatMap((c) => (c.lbs === null ? [] : [c.lbs]))
      if (lbs.length > 0) {
        count = lbs.length
        weight = round1(lbs.reduce((s, v) => s + lbsTo(v, unit), 0) / count)
      }
    }
    weeks.push({
      weekOf: monday,
      weight,
      weighIns: count,
      scores: weekCheckins.findLast((c) => c.scores !== null)?.scores ?? null,
      checkin: weekCheckins.at(-1)?.index ?? null,
      photos: weekCheckins.reduce((n, c) => n + c.photos, 0),
    })
  }
  return weeks
}

function changeOf(from: ProgressWeekT, to: ProgressWeekT, weeks: number): ProgressChangeT {
  const weight = from.weight !== null && to.weight !== null ? round1(to.weight - from.weight) : null
  let scores: Record<string, number> | null = null
  if (from.scores !== null && to.scores !== null) {
    const a = from.scores
    const b = to.scores
    const both = CATEGORIES.filter((c) => typeof a[c] === 'number' && typeof b[c] === 'number')
    if (both.length > 0) {
      scores = Object.fromEntries(both.map((c) => [c, round1((b[c] ?? 0) - (a[c] ?? 0))]))
    }
  }
  return {
    weeks,
    from: from.weekOf,
    weight,
    weightPerWeek: weight === null || weeks === 0 ? null : round2(weight / weeks),
    scores,
  }
}

/**
 * The changes to the newest week (oldest-first `weeks`, as buildWeeks gives them): one for each of
 * PROGRESS_SPANS whose week back is not before the first week, then one since the first week.
 */
export function changesOf(weeks: readonly ProgressWeekT[]): ProgressChangeT[] {
  const first = weeks[0]
  const newest = weeks.at(-1)
  if (first === undefined || newest === undefined || first.weekOf === newest.weekOf) return []
  const byMonday = new Map(weeks.map((w) => [w.weekOf, w]))
  const out: ProgressChangeT[] = []
  for (const span of PROGRESS_SPANS) {
    const from = byMonday.get(addDays(newest.weekOf, -7 * span))
    if (from !== undefined) out.push(changeOf(from, newest, span))
  }
  out.push(changeOf(first, newest, weeksBetween(first.weekOf, newest.weekOf)))
  return out
}

const weeksText = (n: number) => (n === 1 ? '1 week' : `${String(n)} weeks`)

/** The order the trend line prefers a weight change in: a month, a quarter, a week, then since the first. */
const LINE_SPANS = [4, 12, 1] as const

/**
 * One line of the trend in numbers, under MAX_DAILY_LINE_CHARS, such as
 * "Weight −1.8 lb over 4 weeks (−0.5/week) · Overall 6 → 7 over 12 weeks"; "" with no data.
 */
export function trendLine(
  weeks: readonly ProgressWeekT[],
  changes: readonly ProgressChangeT[],
  unit: Unit,
): string {
  const parts: string[] = []
  const withWeight = (c: ProgressChangeT | undefined) => c !== undefined && c.weight !== null
  const change =
    LINE_SPANS.map((s) => changes.find((c) => c.weeks === s)).find(withWeight) ??
    [changes.at(-1)].find(withWeight)
  if (change !== undefined && change.weight !== null) {
    const perWeek =
      change.weeks > 1 && change.weightPerWeek !== null
        ? ` (${signedPerWeek(change.weightPerWeek)}/week)`
        : ''
    parts.push(`Weight ${signed(change.weight)} ${unit} over ${weeksText(change.weeks)}${perWeek}`)
  } else {
    const latest = weeks.findLast((w) => w.weight !== null)
    if (latest?.weight !== undefined && latest.weight !== null) {
      parts.push(`Weight ${latest.weight.toFixed(1)} ${unit}`)
    }
  }
  const judged = weeks.filter((w) => typeof w.scores?.Overall === 'number')
  const a = judged[0]
  const b = judged.at(-1)
  if (a !== undefined && b !== undefined) {
    const from = a.scores?.Overall ?? 0
    const to = b.scores?.Overall ?? 0
    parts.push(
      a === b
        ? `Overall ${String(to)}`
        : `Overall ${String(from)} → ${String(to)} over ${weeksText(weeksBetween(a.weekOf, b.weekOf))}`,
    )
  }
  const line = parts.join(' · ')
  return line.length < MAX_DAILY_LINE_CHARS ? line : `${line.slice(0, MAX_DAILY_LINE_CHARS - 2)}…`
}

/**
 * physique.progress from its parts: the weeks in range newest first, the changes and the line
 * over every week with data up to `asOf`, and the reads.
 */
export function progressOf(args: {
  checkins: readonly ProgressCheckin[]
  weighIns: readonly WeighIn[] | null
  unit: Unit
  /** The owner's day the numbers run to. */
  asOf: string
  /** How many weeks back from asOf's week to list. */
  weeks: number
  reads: readonly ProgressReadT[]
  auto: boolean
}): ProgressT {
  const all = buildWeeks(args)
  const changes = changesOf(all)
  const since = addDays(weekStart(args.asOf), -7 * (args.weeks - 1))
  const [read = null, ...earlier] = args.reads
  return {
    unit: args.unit,
    weeks: all.filter((w) => w.weekOf >= since).reverse(),
    changes,
    line: trendLine(all, changes, args.unit),
    read,
    reads: earlier.slice(0, MAX_EARLIER_READS),
    auto: args.auto,
  }
}

// ---------------------------------------------------------------------------------------------
// The loader: the tables and the Weight portal's history.

/** What Physique reads of weight.history's answer; the rest is ignored. */
const WeightHistory = z.looseObject({
  unit: z.enum(['kg', 'lb']),
  entries: z.array(z.object({ date: z.string(), weight: z.number() })).optional(),
  weeklyAvg: z
    .array(z.object({ weekOf: z.string(), avg: z.number(), n: z.number().int() }))
    .optional(),
})

/** Weight's whole log: its first weigh-in can't be before this. */
const WHOLE_LOG_FROM = '1970-01-01'

/**
 * Weight's weigh-ins up to `to` in the owner's unit, through core (`uses`), or null when the
 * Weight portal is off or can't be read: the check-ins' weights are used then, silently.
 */
export async function weighInsOf(ctx: PluginContext, to: string): Promise<WeighIn[] | null> {
  const unit = ctx.owner().units.weight
  try {
    const h = await ctx.call(
      'weight.history',
      { from: WHOLE_LOG_FROM, to },
      { output: WeightHistory },
    )
    const inUnit = (v: number) =>
      h.unit === unit ? v : h.unit === 'lb' ? v * KG_PER_LB : v / KG_PER_LB
    if (h.weeklyAvg !== undefined) {
      return h.weeklyAvg.map((w) => ({ date: w.weekOf, weight: inUnit(w.avg), n: w.n }))
    }
    return (h.entries ?? []).map((e) => ({ date: e.date, weight: inUnit(e.weight), n: 1 }))
  } catch {
    // Weight off, disabled for this home or failing: never an error here, and never logged
    // with its message, which may carry values.
    ctx.log.debug({ state: 'unavailable' }, 'weight history for progress')
    return null
  }
}

/** The saved reads up to `weekOf` (inclusive), newest first; unreadable rows are skipped. */
export async function readsOf(ctx: PluginContext, upTo?: string): Promise<ProgressReadT[]> {
  const rows = await ctx.db.select().from(progressReads).orderBy(desc(progressReads.weekOf))
  return rows.flatMap((r) => {
    if (upTo !== undefined && r.weekOf > upTo) return []
    try {
      const parsed = ProgressRead.safeParse(JSON.parse(r.data))
      return parsed.success ? [parsed.data] : []
    } catch {
      return []
    }
  })
}

/** Whether the weekly read runs by itself: on unless the owner switched it off. */
export async function progressAuto(ctx: PluginContext): Promise<boolean> {
  const [s] = await ctx.db.select().from(settings).where(eq(settings.id, SETTINGS_ROW))
  return s?.progressAuto ?? true
}

/**
 * Every check-in, as the weeks read them, by index (oldest first in the table). A candid photo
 * (#682) is left out: it is never the week's check-in nor offered to the weekly read.
 */
export async function progressCheckins(ctx: PluginContext): Promise<ProgressCheckin[]> {
  const rows = await ctx.db.select().from(checkins).orderBy(asc(checkins.ord))
  return rows.flatMap((r) => {
    const entry = JSON.parse(r.data) as Entry
    return kindOf(entry) === 'checkin' ? [checkinOf(entry, r.ord)] : []
  })
}

/** physique.progress as of the owner's day `asOf`, from the tables and Weight's history. */
export async function loadProgress(
  ctx: PluginContext,
  opts: { asOf: string; weeks?: number | undefined },
): Promise<ProgressT> {
  return progressOf({
    checkins: await progressCheckins(ctx),
    weighIns: await weighInsOf(ctx, opts.asOf),
    unit: ctx.owner().units.weight,
    asOf: opts.asOf,
    weeks: opts.weeks ?? DEFAULT_PROGRESS_WEEKS,
    reads: await readsOf(ctx, weekStart(opts.asOf)),
    auto: await progressAuto(ctx),
  })
}
