// Meal on the shared timeline (#105, ADR-0086), by the portal's own day key, meal_history's
// `date` (the meal day, which turns at DAY_TURNS_AT_HOUR). An ended day, from its last record as
// History reads it: `items_due` and `items_done` (the record's counts, optional foods left out),
// `perfect` and `fail_day` (1 or 0), and a `day_ended` moment at the record's `endedAt`, the
// owner's local time made UTC with the owner's zone. A day counted as a fail day with no record
// (the day in progress, or a past day nobody logged) has `fail_day` 1 only. A copy rewritten whole
// from the tables, so ending a day, a late tick, a fail day marked or taken back, an extra and a
// backfill all leave the same rows. Logs hold days and counts, never a food.
import { isTimelineDay, type PluginContext, type TimelineRange } from '@silas/sdk'
import { and, asc, desc, eq, gte, lte, type SQL } from 'drizzle-orm'
import { utcOfLocal } from './extras.ts'
import { failDays, history } from './schema.ts'

/** What the timeline reads of a record, leniently: a v0.1 line may lack any of it. */
interface Ended {
  dueCount?: unknown
  doneCount?: unknown
  perfect?: unknown
  endedAt?: unknown
  late?: unknown
}

const countOf = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null

/** The owner's local time as a record keeps it: "2026-11-04T08:12:33". */
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/

/**
 * When the day was ended, UTC. Null for a record a tick made later on a day nobody ended (`late`:
 * its time is the tick's), and for one with no time it can read.
 */
function endedAt(r: Ended, timeZone: string): Date | null {
  if (r.late === true || typeof r.endedAt !== 'string' || !LOCAL_TIME.test(r.endedAt)) return null
  const at = utcOfLocal(r.endedAt, timeZone)
  return Number.isNaN(at.getTime()) ? null : at
}

async function writeRows(
  ctx: PluginContext,
  date: string,
  record: { value: unknown } | undefined,
  failed: boolean,
): Promise<void> {
  const zone = ctx.owner().timeZone
  await ctx.timeline.rewriteDay(date, (w) => {
    if (record === undefined) {
      if (failed) w.metric('fail_day', 1)
      return
    }
    const r = (
      typeof record.value === 'object' && record.value !== null ? record.value : {}
    ) as Ended
    const due = countOf(r.dueCount)
    const done = countOf(r.doneCount)
    if (due !== null) w.metric('items_due', due)
    if (done !== null) w.metric('items_done', done)
    w.metric('perfect', r.perfect === true ? 1 : 0)
    w.metric('fail_day', failed ? 1 : 0)
    const at = endedAt(r, zone)
    if (at !== null) w.event('day_ended', { at })
  })
}

/** Rewrites the meal day `date` from its last record and its fail day; with neither, nothing. */
export async function writeDay(ctx: PluginContext, date: string): Promise<void> {
  const [ended] = await ctx.db
    .select({ record: history.record })
    .from(history)
    .where(eq(history.date, date))
    .orderBy(desc(history.id))
    .limit(1)
  const marked = await ctx.db
    .select({ date: failDays.date })
    .from(failDays)
    .where(eq(failDays.date, date))
  const record = ended === undefined ? undefined : { value: ended.record }
  await writeRows(ctx, date, record, marked.length > 0)
}

/**
 * After a change to the meal day `date` (its record, its fail day): the day on the timeline. A
 * failure never fails the change: it is logged with the day and the error's kind, and the day
 * waits for its next change or `cli timeline backfill meal`.
 */
export async function afterChange(ctx: PluginContext, date: string): Promise<void> {
  try {
    await writeDay(ctx, date)
  } catch (err) {
    ctx.log.warn({ day: date, kind: (err as Error).name }, 'meal timeline not written')
  }
}

const within = (column: typeof history.date | typeof failDays.date, range: TimelineRange) => {
  const where: SQL[] = []
  if (range.from !== undefined) where.push(gte(column, range.from))
  if (range.to !== undefined) where.push(lte(column, range.to))
  return and(...where)
}

/** The timeline's backfill: every meal day with a record or a fail day within `range`. */
export async function backfill(ctx: PluginContext, range: TimelineRange): Promise<void> {
  const rows = await ctx.db
    .select({ date: history.date, record: history.record })
    .from(history)
    .where(within(history.date, range))
    .orderBy(asc(history.id))
  // The day's last record, as History reads it (a day ended twice has two).
  const last = new Map(rows.map((r) => [r.date, { value: r.record }]))
  const marked = await ctx.db
    .select({ date: failDays.date })
    .from(failDays)
    .where(within(failDays.date, range))
  const failed = new Set(marked.map((r) => r.date))
  const dates = [...new Set([...last.keys(), ...failed])].sort()
  // A day key that isn't a calendar day (none should be) is skipped, not the whole backfill.
  const days = dates.filter((d) => isTimelineDay(d))
  for (const date of days) await writeRows(ctx, date, last.get(date), failed.has(date))
  ctx.log.info(
    { days: days.length, skipped: dates.length - days.length },
    'meal timeline backfilled',
  )
}
