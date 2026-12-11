// The meal portal's daily line (ADR-0025): how much of a day's plan was checked off, from its
// own tables. An ended day reads its history record (what End day saved); the meal day in
// progress counts its ticks against what is due, on the owner's today only. Ticks are kept by
// weekday ("Mon".."Sun") for
// the week in progress, so a date is matched through the week's state, never against them.
// Like a finished day, the count leaves out optional items (#207). A day the owner counted as a
// fail day says so after the count, and a day with extra food (#1344) or a cheat meal says how much
// before that.
import type { PluginContext } from '@silas/sdk'
import { and, desc, eq, like } from 'drizzle-orm'
import type { Day, ExtraFood } from '../contract.ts'
import { kcalOf } from './estimate.ts'
import { counting } from './extras.ts'
import { readPlan } from './plan.ts'
import { checks, extras, failDays, history, state } from './schema.ts'
import { dayDate, dueOn, mealDayAt, optionalForPerfect } from './week.ts'

const line = (done: number, due: number): string | null =>
  due > 0 ? `${String(done)} of ${String(due)} meal items checked off.` : null

/** An ended day's counts from its history record, read leniently (v0.1 wrote some of them). */
function fromRecord(record: unknown): string | null {
  const r = (typeof record === 'object' && record !== null ? record : {}) as {
    doneCount?: unknown
    dueCount?: unknown
  }
  return typeof r.doneCount === 'number' && typeof r.dueCount === 'number'
    ? line(r.doneCount, r.dueCount)
    : null
}

/** ", about 640 calories" for what has an estimate; nothing with none. */
const about = (rows: readonly { foods: ExtraFood[] | null }[]): string => {
  const kcal = rows.reduce((n, r) => n + (kcalOf(r.foods) ?? 0), 0)
  return kcal === 0 ? '' : `, about ${String(kcal)} calories`
}

export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  const count = await countLine(day, ctx)
  const rows = await ctx.db
    .select({ cheat: extras.cheat, foods: extras.foods })
    .from(extras)
    .where(eq(extras.day, day))
  const eaten = counting(rows)
  const cheat = rows.filter((r) => r.cheat)
  const [failed] = await ctx.db
    .select({ date: failDays.date })
    .from(failDays)
    .where(eq(failDays.date, day))
  const parts = [
    count,
    eaten.length === 0
      ? null
      : `${String(eaten.length)} extra ${eaten.length === 1 ? 'food' : 'foods'}${about(eaten)}.`,
    cheat.length === 0 ? null : `A cheat meal${about(cheat)}.`,
    failed === undefined ? null : 'A fail day.',
  ].filter((p) => p !== null)
  return parts.length === 0 ? null : parts.join(' ')
}

/** How much of the day's plan was checked off, or null when nothing was due or it isn't known. */
async function countLine(day: string, ctx: PluginContext): Promise<string | null> {
  // A day ended twice (End day pressed again after a week rolled back) counts as it ended last.
  const [ended] = await ctx.db
    .select({ record: history.record })
    .from(history)
    .where(eq(history.date, day))
    .orderBy(desc(history.id))
    .limit(1)
  if (ended !== undefined) return fromRecord(ended.record)
  // A past day isn't counted from its ticks: the nightly row would keep a half-ticked day for
  // good. Today's line counts the meal day in progress: today's, or until it turns at 04:00 the
  // day before (mealDayAt), as the console's list and the reminder read it.
  if (day !== ctx.dayOf()) return null
  const [s] = await ctx.db.select().from(state).where(eq(state.id, 1))
  const inProgress = s === undefined ? null : dayDate(s.week, s.cur as Day)
  const mealDay = mealDayAt(ctx.now(), ctx.owner().timeZone)
  if (s === undefined || (inProgress !== day && inProgress !== mealDay)) return null
  const due = dueOn(await readPlan(ctx), s.week, s.cur as Day).filter((e) => !optionalForPerfect(e))
  const ticked = new Set(
    (await ctx.db.select().from(checks).where(eq(checks.day, s.cur)))
      .filter((t) => t.done)
      .map((t) => t.item),
  )
  return line(due.filter((e) => ticked.has(e.id)).length, due.length)
}

/**
 * Whether the owner used the portal on `day` (#513): an item ticked that day (a tick keeps its
 * local time), an extra food logged on it, or the day ended with something checked off.
 */
export async function active(day: string, ctx: PluginContext): Promise<boolean> {
  const [tick] = await ctx.db
    .select({ item: checks.item })
    .from(checks)
    .where(and(eq(checks.done, true), like(checks.checkedAt, `${day}T%`)))
    .limit(1)
  if (tick !== undefined) return true
  const [extra] = await ctx.db
    .select({ id: extras.id })
    .from(extras)
    .where(eq(extras.day, day))
    .limit(1)
  if (extra !== undefined) return true
  const ended = await ctx.db
    .select({ record: history.record })
    .from(history)
    .where(eq(history.date, day))
  // Any item ticked, optional ones too, as a tick in the open week counts; a v0.1 record may have
  // only the count.
  return ended.some((e) => {
    const r = (e.record ?? {}) as { doneCount?: unknown; items?: unknown }
    if (typeof r.doneCount === 'number' && r.doneCount > 0) return true
    return (
      Array.isArray(r.items) && r.items.some((i) => (i as { checked?: unknown }).checked === true)
    )
  })
}
