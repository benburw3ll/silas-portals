// Extra food (#1344): what the owner ate that isn't on the plan, a row each in meal_extras, kept
// so the extras can be analysed once more days are tracked. A meal day with any that isn't a cheat
// meal ends as a fail day (End day and the 04:00 turn, in ./index.ts). This file holds the reads,
// the times and the counts; nothing here writes. Logs never carry a food or a reason.
import type { PluginContext } from '@silas/sdk'
import { and, asc, eq, gte, lte } from 'drizzle-orm'
import {
  DAYS,
  EXTRA_REASONS,
  type Day,
  type Extra,
  type ExtraFood,
  type ExtraReason,
  type OffPlanWeek,
} from '../contract.ts'
import { kcalOf } from './estimate.ts'
import { extras, failDays } from './schema.ts'
import {
  addDays,
  DAY_TURNS_AT_HOUR,
  localSeconds,
  mondayOf,
  weekdayOf,
  type RecordExtra,
} from './week.ts'

export interface ExtraRow {
  id: string
  /** The meal day it counts on. */
  day: string
  food: string
  reason: string | null
  /** UTC, or null when no time is known. */
  eatenAt: string | null
  createdAt: string
  /** The allowed cheat meal, which never makes its day a fail day. */
  cheat: boolean
  /** Null until estimated. */
  foods: ExtraFood[] | null
}

/** The extras that count against their day: every one that isn't a cheat meal. */
export const counting = <T extends { cheat: boolean }>(rows: readonly T[]): T[] =>
  rows.filter((r) => !r.cheat)

/**
 * The days a cheat meal excuses: one was logged and the day isn't a fail day. Such a day never
 * ends a streak, perfect or not, since the meal it replaced stays unticked.
 */
export async function excusedDays(ctx: PluginContext): Promise<Set<string>> {
  const days = await ctx.db.select({ day: extras.day }).from(extras).where(eq(extras.cheat, true))
  const failed = new Set(
    (await ctx.db.select({ date: failDays.date }).from(failDays)).map((f) => f.date),
  )
  return new Set(days.map((d) => d.day).filter((d) => !failed.has(d)))
}

/** A meal day's extras, oldest first. */
export const extrasOn = async (ctx: PluginContext, day: string): Promise<ExtraRow[]> =>
  await ctx.db
    .select()
    .from(extras)
    .where(eq(extras.day, day))
    .orderBy(asc(extras.createdAt), asc(extras.id))

/** The extras of the meal days `from` to `to`, oldest first. */
export const extrasBetween = async (
  ctx: PluginContext,
  from: string,
  to: string,
): Promise<ExtraRow[]> =>
  await ctx.db
    .select()
    .from(extras)
    .where(and(gte(extras.day, from), lte(extras.day, to)))
    .orderBy(asc(extras.day), asc(extras.createdAt), asc(extras.id))

const reasonOf = (reason: string | null): ExtraReason | null =>
  (EXTRA_REASONS as readonly string[]).includes(reason ?? '') ? (reason as ExtraReason) : null

/** When a row was eaten on the owner's clock ("2026-11-04T20:14:00"), or null. */
const localOf = (row: ExtraRow, timeZone: string): string | null =>
  row.eatenAt === null ? null : localSeconds(new Date(row.eatenAt), timeZone)

/** A row as the widget and Silas see it: the time as HH:MM on the owner's clock. */
export function extraView(row: ExtraRow, timeZone: string): Extra {
  return {
    id: row.id,
    food: row.food,
    reason: reasonOf(row.reason),
    time: localOf(row, timeZone)?.slice(11, 16) ?? null,
    cheat: row.cheat,
    kcal: kcalOf(row.foods),
    foods: row.foods,
  }
}

/** A day's extras by meal day, each as extraView gives it. */
export function extrasByDay(rows: readonly ExtraRow[], timeZone: string): Map<string, Extra[]> {
  const out = new Map<string, Extra[]>()
  for (const row of rows) out.set(row.day, [...(out.get(row.day) ?? []), extraView(row, timeZone)])
  return out
}

export const recordExtras = (rows: readonly ExtraRow[], timeZone: string): RecordExtra[] =>
  rows.map((row) => ({
    food: row.food,
    reason: reasonOf(row.reason),
    at: localOf(row, timeZone),
    ...(row.cheat ? { cheat: true as const } : {}),
  }))

/**
 * An ended day's record with its extras put right (one added or removed after the day ended):
 * `extras` replaced where it sits, or added last, and left out when none remain. Nothing else in
 * the record changes.
 */
export function recordWithExtras(
  record: unknown,
  list: readonly RecordExtra[],
): Record<string, unknown> {
  const r = (typeof record === 'object' && record !== null ? record : {}) as Record<string, unknown>
  const out: Record<string, unknown> = {}
  let placed = list.length === 0
  for (const [key, value] of Object.entries(r)) {
    if (key === 'extras') continue
    // Before `items`, where endOfDay writes it.
    if (key === 'items' && !placed) {
      out.extras = [...list]
      placed = true
    }
    out[key] = value
  }
  if (!placed) out.extras = [...list]
  return out
}

/** The UTC instant of a wall-clock time ("2026-11-04T20:14:00") in `timeZone`. */
export function utcOfLocal(local: string, timeZone: string): Date {
  const want = Date.parse(`${local}Z`)
  let guess = want
  // Twice: the first pass lands within the zone's offset, the second settles a clock change.
  for (let i = 0; i < 2; i++) {
    guess += want - Date.parse(`${localSeconds(new Date(guess), timeZone)}Z`)
  }
  return new Date(guess)
}

/**
 * When HH:MM on the meal day `day` was: that calendar day, or the next one for a time before
 * DAY_TURNS_AT_HOUR (the meal day runs on until then).
 */
export function eatenAtOn(day: string, time: string, timeZone: string): Date {
  const date = Number(time.slice(0, 2)) < DAY_TURNS_AT_HOUR ? addDays(day, 1) : day
  return utcOfLocal(`${date}T${time}:00`, timeZone)
}

/** The most weeks `offPlanWeeks` answers with: 84 days, which weight.history gives day by day. */
export const MAX_WEEKS = 12

/**
 * Each week's food off the plan beside its average weight, from the Monday `from` to the week of
 * `to`. A week's average, not a morning's weigh-in: one morning is mostly water.
 */
export function offPlanWeeks(
  from: string,
  to: string,
  rows: readonly { day: string; cheat: boolean; kcal: number | null }[],
  weighIns: ReadonlyMap<string, number> | null,
): OffPlanWeek[] {
  const weeks: OffPlanWeek[] = []
  for (let week = from; week <= to; week = addDays(week, 7)) {
    const mine = rows.filter((r) => mondayOf(r.day) === week)
    const sum = (cheat: boolean) =>
      mine.filter((r) => r.cheat === cheat).reduce((n, r) => n + (r.kcal ?? 0), 0)
    const weights = [...(weighIns ?? [])].filter(([d]) => mondayOf(d) === week).map(([, w]) => w)
    weeks.push({
      week,
      extraKcal: sum(false),
      cheatKcal: sum(true),
      unestimated: mine.filter((r) => r.kcal === null).length,
      avgWeight:
        weights.length === 0
          ? null
          : Math.round((weights.reduce((n, w) => n + w, 0) / weights.length) * 10) / 10,
    })
  }
  return weeks
}

/** The most foods meal.extras names. */
const MAX_FOODS = 10

/** The foods eaten most, by name in any case, the most calories first among equals. */
function foodsEaten(rows: readonly ExtraRow[]) {
  const seen = new Map<string, { name: string; count: number; kcal: number }>()
  for (const f of rows.flatMap((r) => r.foods ?? [])) {
    const key = f.name.toLowerCase()
    const had = seen.get(key) ?? { name: f.name, count: 0, kcal: 0 }
    seen.set(key, {
      ...had,
      count: had.count + 1,
      kcal: had.kcal + Math.round(f.amount * f.kcalEach),
    })
  }
  return [...seen.values()].sort((a, b) => b.count - a.count || b.kcal - a.kcal).slice(0, MAX_FOODS)
}

/**
 * The counts meal.extras answers with: the foods eaten most, and how many by reason, by weekday
 * and by hour of the owner's clock.
 */
export function extrasStats(rows: readonly ExtraRow[], timeZone: string) {
  const reasons = new Map<ExtraReason | 'none', number>()
  const weekdays = new Map<Day, number>()
  const hours = new Map<number, number>()
  const bump = <K>(m: Map<K, number>, key: K) => m.set(key, (m.get(key) ?? 0) + 1)
  for (const row of rows) {
    bump(reasons, reasonOf(row.reason) ?? 'none')
    bump(weekdays, weekdayOf(row.day))
    const local = localOf(row, timeZone)
    if (local !== null) bump(hours, Number(local.slice(11, 13)))
  }
  return {
    count: rows.length,
    cheats: rows.filter((r) => r.cheat).length,
    foods: foodsEaten(rows),
    daysWithExtras: new Set(rows.map((r) => r.day)).size,
    reasons: [...reasons]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count),
    weekdays: DAYS.map((day) => ({ day, count: weekdays.get(day) ?? 0 })),
    hours: [...hours].map(([hour, count]) => ({ hour, count })).sort((a, b) => a.hour - b.hour),
  }
}
