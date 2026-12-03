// Quit That on the shared timeline (#105, ADR-0086): per habit, by its id and never its name, the
// day's uses and urges waited out (count), the plan's limit on a day it gives one, and the day's
// logged dose in kg when the habit counts in a mass unit; a `had` or `waited` moment per entry.
// Ids and numbers only: no name, product, note or text reaches a row (ADR-0083). A copy rewritten
// whole from quit_that_entries and quit_that_habits, so a log, an undo, a correction, a backfill
// and a re-run all leave the same rows. A habit's rows are on the days it has entries; a day with
// none rewrites to nothing. Logs hold counts, never a value.
import {
  inTimelineRange,
  isTimelineDay,
  type PluginContext,
  type TimelineDayWriter,
  type TimelineRange,
} from '@silas/sdk'
import { and, asc, eq, gte, inArray, isNotNull, lt } from 'drizzle-orm'
import { tidy } from './amount.ts'
import { dayRange } from './days.ts'
import { planFor } from './plan.ts'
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

const readHabits = (ctx: PluginContext, ids?: readonly string[]) =>
  ctx.db
    .select(habitColumns)
    .from(habits)
    .where(ids === undefined ? undefined : inArray(habits.id, [...ids]))
    .orderBy(asc(habits.sort), asc(habits.createdAt))

const readEntries = (ctx: PluginContext, where?: ReturnType<typeof eq>) =>
  ctx.db.select(entryColumns).from(entries).where(where).orderBy(asc(entries.at), asc(entries.id))

/** A habit with its entries by day and its uses per day, which the plan's limit reads. */
interface Kept {
  habit: HabitPart
  byDay: Map<string, EntryPart[]>
  uses: Map<string, number>
}

function keep(list: readonly HabitPart[], rows: readonly EntryPart[]): Kept[] {
  const kept = new Map(
    list.map((habit): [string, Kept] => [habit.id, { habit, byDay: new Map(), uses: new Map() }]),
  )
  for (const e of rows) {
    const k = kept.get(e.habitId)
    if (k === undefined) continue
    k.byDay.set(e.day, [...(k.byDay.get(e.day) ?? []), e])
    if (e.kind === 'had') k.uses.set(e.day, (k.uses.get(e.day) ?? 0) + 1)
  }
  return [...kept.values()]
}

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
 * The day's dose in kg (ADR-0020's one unit for mass): the amounts its uses were logged with, in
 * the habit's unit, when that unit is a mass (mcg, mg, g, kg). None when no use carries an amount
 * or the habit counts in anything else; a use with no amount adds nothing.
 */
function doseKg(habit: HabitPart, had: readonly EntryPart[]): number | null {
  const mg = mgIn(habit.amountUnit)
  const logged = had.flatMap((e) => (e.amount === null ? [] : [e.amount]))
  if (mg === null || logged.length === 0) return null
  return (tidy(logged.reduce((sum, a) => sum + a, 0)) * mg) / MG_PER_KG
}

function writeRows(w: TimelineDayWriter, day: string, kept: readonly Kept[]): void {
  for (const k of kept) {
    const list = k.byDay.get(day)
    if (list === undefined) continue
    const subject = k.habit.id
    const had = list.filter((e) => e.kind === 'had')
    w.metric('uses', had.length, { subject })
    w.metric('waits', list.length - had.length, { subject })
    const limit = limitOn(k, day)
    if (limit !== null) w.metric('limit', limit, { subject })
    const kg = doseKg(k.habit, had)
    if (kg !== null) w.metric('dose', kg, { subject })
    for (const e of list) {
      if (e.kind === 'had') w.event('had', { at: e.at, subject })
      else w.event('waited', { at: e.at, subject })
    }
  }
}

/** Rewrites one owner day from the tables: its entries, and the uses before it the limit reads. */
async function writeDay(ctx: PluginContext, day: string): Promise<void> {
  const today = await readEntries(ctx, eq(entries.day, day))
  const list = await readHabits(ctx, [...new Set(today.map((e) => e.habitId))])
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
  const kept = keep(list, [...before, ...today])
  await ctx.timeline.rewriteDay(day, (w) => {
    writeRows(w, day, kept)
  })
}

/**
 * Rewrites the days a change touched. A failure never fails the change: it is logged with counts,
 * and the day waits for its next change or `cli timeline backfill quit-that`.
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
 * since a use on an earlier day (a backdated log, at most a week back) can move a later limit.
 */
export async function keepFrom(ctx: PluginContext, day: string): Promise<void> {
  const today = ctx.dayOf(ctx.now())
  await keepDays(ctx, isTimelineDay(day) && day < today ? dayRange(day, today) : [day])
}

/** After a habit's unit changed: every day its uses carry an amount on, whose dose it moved. */
export async function keepDosed(ctx: PluginContext, habitId: string): Promise<void> {
  let days: string[]
  try {
    const rows = await ctx.db
      .selectDistinct({ day: entries.day })
      .from(entries)
      .where(and(eq(entries.habitId, habitId), isNotNull(entries.amount)))
    days = rows.map((r) => r.day)
  } catch (err) {
    ctx.log.warn({ habit: habitId, kind: (err as Error).name }, 'Quit That timeline not written')
    return
  }
  await keepDays(ctx, days)
}

/**
 * The timeline's backfill: every day with an entry within `range`, oldest first, each from every
 * habit (archived ones too: their history stays) and every entry, as writeDay() reads them.
 */
export async function backfill(ctx: PluginContext, range: TimelineRange): Promise<void> {
  const rows = await readEntries(ctx)
  const kept = keep(await readHabits(ctx), rows)
  const days = [...new Set(rows.map((e) => e.day))]
    .filter((d) => isTimelineDay(d) && inTimelineRange(d, range))
    .sort()
  for (const day of days) {
    await ctx.timeline.rewriteDay(day, (w) => {
      writeRows(w, day, kept)
    })
  }
  ctx.log.info({ days: days.length, entries: rows.length }, 'Quit That timeline backfilled')
}
