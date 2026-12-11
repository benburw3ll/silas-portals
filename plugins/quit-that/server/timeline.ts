// Quit That on the shared timeline (#105, ADR-0086): per habit, by its id and never its name, the
// day's uses and urges waited out (count), the plan's limit on a day it gives one, and the day's
// dose total in kg when the habit counts in a mass unit; a `had` or `waited` moment per entry.
// Ids and numbers only: no name, product, note or text reaches a row (ADR-0083). A copy rewritten
// whole from quit_that_entries and quit_that_habits, so a log, an undo, a correction, a backfill
// and a re-run all leave the same rows. Logs hold counts, never a value.
//
// A habit is tracked from the day it began (the day it was added, or its first entry's when one
// was logged back before that) to the day it was archived, or on. A tracked day with no entries
// reads 0 uses and 0 waits, so a quiet day, and a habit the owner has stopped, is a number the
// query tools can compare; days before it began, and after it was archived, have no rows.
import {
  inTimelineRange,
  isTimelineDay,
  type PluginContext,
  type TimelineDayWriter,
  type TimelineRange,
} from '@silas/sdk'
import { and, asc, eq, gte, inArray, isNull, lt, min } from 'drizzle-orm'
import { amountsByDay } from './amount.ts'
import { dayRange } from './days.ts'
import { planFor } from './plan.ts'
import { presetsOf, productsOf } from './products.ts'
import { entries, habits } from './schema.ts'
import { mgIn } from './units.ts'

const MG_PER_KG = 1_000_000

const habitColumns = {
  id: habits.id,
  planMode: habits.planMode,
  startLimit: habits.startLimit,
  goal: habits.goal,
  stepBy: habits.stepBy,
  stepEveryDays: habits.stepEveryDays,
  planStart: habits.planStart,
  limitBy: habits.limitBy,
  amountUnit: habits.amountUnit,
  createdAt: habits.createdAt,
  archivedAt: habits.archivedAt,
}
const entryColumns = {
  habitId: entries.habitId,
  kind: entries.kind,
  at: entries.at,
  day: entries.day,
  amount: entries.amount,
}

type HabitPart = Awaited<ReturnType<typeof readHabits>>[number]
type EntryPart = Awaited<ReturnType<typeof readEntries>>[number]

/** Every habit, with its presets as habits.ts reads them: the default product's dose is first. */
async function readHabits(ctx: PluginContext) {
  const rows = await ctx.db
    .select(habitColumns)
    .from(habits)
    .orderBy(asc(habits.sort), asc(habits.createdAt))
  const list = await productsOf(
    ctx,
    rows.map((h) => h.id),
  )
  return rows.map((h) => ({
    ...h,
    presets: presetsOf(
      list.filter((p) => p.habitId === h.id),
      h.amountUnit,
    ),
  }))
}

const readEntries = (ctx: PluginContext, where?: ReturnType<typeof eq>) =>
  ctx.db.select(entryColumns).from(entries).where(where).orderBy(asc(entries.at), asc(entries.id))

/** Each habit's first entry's day. */
async function firstDays(ctx: PluginContext): Promise<Map<string, string>> {
  const rows = await ctx.db
    .select({ habitId: entries.habitId, day: min(entries.day) })
    .from(entries)
    .groupBy(entries.habitId)
  return new Map(rows.flatMap((r) => (r.day === null ? [] : [[r.habitId, r.day] as const])))
}

/** A habit with the days it is tracked on, its entries by day and its uses per day. */
interface Kept {
  habit: HabitPart
  /** The day it began. */
  from: string
  /** The day it was archived (its last), or null while it is tracked. */
  until: string | null
  byDay: Map<string, EntryPart[]>
  uses: Map<string, number>
}

function keep(
  ctx: PluginContext,
  list: readonly HabitPart[],
  firsts: ReadonlyMap<string, string>,
  rows: readonly EntryPart[],
): Kept[] {
  const kept = new Map(
    list.map((habit): [string, Kept] => {
      const added = ctx.dayOf(new Date(habit.createdAt))
      const first = firsts.get(habit.id) ?? added
      return [
        habit.id,
        {
          habit,
          from: first < added ? first : added,
          until: habit.archivedAt === null ? null : ctx.dayOf(new Date(habit.archivedAt)),
          byDay: new Map(),
          uses: new Map(),
        },
      ]
    }),
  )
  for (const e of rows) {
    const k = kept.get(e.habitId)
    if (k === undefined) continue
    k.byDay.set(e.day, [...(k.byDay.get(e.day) ?? []), e])
    if (e.kind === 'had') k.uses.set(e.day, (k.uses.get(e.day) ?? 0) + 1)
  }
  return [...kept.values()]
}

const tracked = (k: Kept, day: string): boolean =>
  day >= k.from && (k.until === null || day <= k.until)

/** The days a habit is tracked on, up to `today`. */
const trackedDays = (k: Kept, today: string): string[] =>
  dayRange(k.from, k.until !== null && k.until < today ? k.until : today)

/**
 * The plan's limit on `day`, as the habit's history reads it (habits.ts daysOf()): none before the
 * plan's start, while measuring or tracking only, and none when the limit counts an amount, which
 * is no count (the timeline's `limit` is one).
 */
function limitOn({ habit, uses }: Kept, day: string): number | null {
  if (habit.limitBy !== 'uses' || day < habit.planStart) return null
  const plan = {
    mode: habit.planMode,
    startLimit: habit.startLimit,
    goal: habit.goal,
    stepBy: habit.stepBy,
    stepEveryDays: habit.stepEveryDays,
  }
  return planFor(day, habit.planStart, plan, (d) => uses.get(d) ?? 0).limit
}

/**
 * The day's dose in kg (ADR-0020's one unit for mass), for a habit counted in a mass unit (mcg,
 * mg, g, kg): the portal's own day total (amountsByDay(), #1358), where a use logged without an
 * amount counts the default product's default dose (1 with no products), and 0 on a day with no
 * use. None for a habit counted in anything else.
 */
function doseKg(habit: HabitPart, day: string, had: readonly EntryPart[]): number | null {
  const mg = mgIn(habit.amountUnit)
  if (mg === null) return null
  return ((amountsByDay(had, habit)?.get(day) ?? 0) * mg) / MG_PER_KG
}

function writeRows(w: TimelineDayWriter, day: string, kept: readonly Kept[]): void {
  for (const k of kept) {
    const list = k.byDay.get(day) ?? []
    if (list.length === 0 && !tracked(k, day)) continue
    const subject = k.habit.id
    const had = list.filter((e) => e.kind === 'had')
    w.metric('uses', had.length, { subject })
    w.metric('waits', list.length - had.length, { subject })
    const limit = limitOn(k, day)
    if (limit !== null) w.metric('limit', limit, { subject })
    const kg = doseKg(k.habit, day, had)
    if (kg !== null) w.metric('dose', kg, { subject })
    for (const e of list) {
      if (e.kind === 'had') w.event('had', { at: e.at, subject })
      else w.event('waited', { at: e.at, subject })
    }
  }
}

/**
 * Rewrites one owner day from the tables: every habit tracked on it (with its entries, or 0), and
 * the uses before it that the plan's limit reads.
 */
async function writeDay(ctx: PluginContext, day: string): Promise<void> {
  const list = await readHabits(ctx)
  const today = await readEntries(ctx, eq(entries.day, day))
  const planned = list.filter((h) => h.limitBy === 'uses' && h.planStart <= day)
  const from = planned.map((h) => h.planStart).sort()[0]
  const before =
    from === undefined
      ? []
      : await ctx.db
          .select(entryColumns)
          .from(entries)
          .where(
            and(
              inArray(
                entries.habitId,
                planned.map((h) => h.id),
              ),
              eq(entries.kind, 'had'),
              gte(entries.day, from),
              lt(entries.day, day),
            ),
          )
  const kept = keep(ctx, list, await firstDays(ctx), [...before, ...today])
  await ctx.timeline.rewriteDay(day, (w) => {
    writeRows(w, day, kept)
  })
}

/**
 * Rewrites the days a change touched. A failure never fails the change: it is logged with counts,
 * and the day waits for the next catch-up, its next change or `cli timeline backfill quit-that`.
 */
export async function keepDays(ctx: PluginContext, days: Iterable<string>): Promise<void> {
  const list = [...new Set(days)].filter(isTimelineDay).sort()
  let failed = 0
  let kind = ''
  for (const day of list) {
    try {
      await writeDay(ctx, day)
    } catch (err) {
      failed += 1
      kind = (err as Error).name
    }
  }
  if (failed > 0)
    ctx.log.warn({ days: list.length, failed, kind }, 'Quit That timeline not written')
}

/**
 * After a use or an urge is logged or undone on `day`: that day and each one after it to today,
 * since a use on an earlier day (a backdated log, at most a week back) can move a later limit, and
 * one logged before the habit was added moves the day it began.
 */
export async function keepFrom(ctx: PluginContext, day: string): Promise<void> {
  const today = ctx.dayOf(ctx.now())
  await keepDays(ctx, isTimelineDay(day) && day < today ? dayRange(day, today) : [day])
}

/** After a habit's unit changed: every day it is tracked on, whose dose (or its 0) it moved. */
export async function keepHabit(ctx: PluginContext, habitId: string): Promise<void> {
  let days: string[]
  try {
    const kept = keep(ctx, await readHabits(ctx), await firstDays(ctx), [])
    const k = kept.find((x) => x.habit.id === habitId)
    days = k === undefined ? [] : trackedDays(k, ctx.dayOf(ctx.now()))
  } catch (err) {
    ctx.log.warn({ habit: habitId, kind: (err as Error).name }, 'Quit That timeline not written')
    return
  }
  await keepDays(ctx, days)
}

/**
 * After a habit's default dose may have moved (a product added, changed, archived or restored, or
 * its presets written): the days a use was logged on without an amount, which that dose prices
 * (doseKg()), and `also`, the days a correction refigured. No other day's rows read the products.
 */
export async function keepUnpriced(
  ctx: PluginContext,
  habitId: string,
  also: Iterable<string> = [],
): Promise<void> {
  let days: string[] = []
  try {
    const rows = await ctx.db
      .selectDistinct({ day: entries.day })
      .from(entries)
      .where(and(eq(entries.habitId, habitId), eq(entries.kind, 'had'), isNull(entries.amount)))
    days = rows.map((r) => r.day)
  } catch (err) {
    ctx.log.warn({ habit: habitId, kind: (err as Error).name }, 'Quit That timeline not written')
  }
  await keepDays(ctx, [...also, ...days])
}

/**
 * Brings every habit's days up to today (#105): each tracked day the timeline has no `uses` row
 * for, such as the quiet days since the last log, or the days the hub was off. A job calls it once
 * a day; answers whether it got through, and never throws.
 */
export async function catchUp(ctx: PluginContext): Promise<boolean> {
  try {
    const today = ctx.dayOf(ctx.now())
    const kept = keep(ctx, await readHabits(ctx), await firstDays(ctx), [])
    const from = kept.map((k) => k.from).sort()[0]
    if (from === undefined || from > today) return true
    const have = await ctx.timeline.read({ metric: 'uses', from, to: today })
    const seen = new Set(have.map((r) => `${r.subject}/${r.day}`))
    const missing = kept.flatMap((k) =>
      trackedDays(k, today).filter((d) => !seen.has(`${k.habit.id}/${d}`)),
    )
    if (missing.length > 0) {
      await keepDays(ctx, missing)
      ctx.log.info({ days: new Set(missing).size }, 'Quit That timeline caught up')
    }
    return true
  } catch (err) {
    ctx.log.warn({ kind: (err as Error).name }, 'Quit That timeline not caught up')
    return false
  }
}

/**
 * The timeline's backfill: every day within `range` that a habit is tracked on or has an entry on,
 * up to today, oldest first, each from every habit (archived ones too: their history stays) and
 * every entry, as writeDay() reads them.
 */
export async function backfill(ctx: PluginContext, range: TimelineRange): Promise<void> {
  const today = ctx.dayOf(ctx.now())
  const rows = await readEntries(ctx)
  const kept = keep(ctx, await readHabits(ctx), await firstDays(ctx), rows)
  const days = [
    ...new Set([...rows.map((e) => e.day), ...kept.flatMap((k) => trackedDays(k, today))]),
  ]
    .filter((d) => isTimelineDay(d) && inTimelineRange(d, range))
    .sort()
  for (const day of days) {
    await ctx.timeline.rewriteDay(day, (w) => {
      writeRows(w, day, kept)
    })
  }
  ctx.log.info({ days: days.length, entries: rows.length }, 'Quit That timeline backfilled')
}
