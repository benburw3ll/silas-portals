// To-do on the shared timeline (#105, ADR-0086): `done`, how many things were finished on an owner
// day: the tasks done then (done_at through ctx.dayOf()) and the Daily items ticked on it (by the
// Daily day each tick counts for, as the daily line counts them). Ids and counts only: no title,
// area or room reaches a row. A copy rewritten whole from todo_tasks and todo_daily_ticks, so a
// done, a reopen, a done task deleted, a tick, an untick, a backfill and a re-run all leave the
// same rows. Logs hold days and counts, never a title.
//
// To-do is tracked from the day its first task was added (or its first Daily tick, when that is
// earlier) to today: a tracked day with nothing finished reads 0, so a quiet day is a number the
// query tools can compare, and the days before it have no row. The todo.tick job brings the quiet
// days up to today once an owner day (catchUp()).
import { inTimelineRange, isTimelineDay, type PluginContext, type TimelineRange } from '@silas/sdk'
import { and, count, eq, gte, isNotNull, lt, min } from 'drizzle-orm'
import { dailyTicks, tasks } from './schema.ts'
import { addDays } from './time.ts'

/** Every owner day from `from` to `to`, both included. */
function dayRange(from: string, to: string): string[] {
  const out: string[] = []
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d)
  return out
}

/** A stored time's owner day; null for one that isn't a time. */
function dayAt(ctx: PluginContext, at: string): string | null {
  const t = new Date(at)
  return Number.isNaN(t.getTime()) ? null : ctx.dayOf(t)
}

/** The first tracked day: the first task's, or the first tick's when earlier; null with neither. */
async function firstDay(ctx: PluginContext): Promise<string | null> {
  const [task] = await ctx.db.select({ at: min(tasks.createdAt) }).from(tasks)
  const [tick] = await ctx.db.select({ day: min(dailyTicks.day) }).from(dailyTicks)
  const added = task?.at == null ? null : dayAt(ctx, task.at)
  const days = [added, tick?.day ?? null].filter((d): d is string => d !== null && isTimelineDay(d))
  return days.sort()[0] ?? null
}

/** How many tasks were done and Daily items ticked on `day`. */
async function doneOn(ctx: PluginContext, day: string): Promise<number> {
  // A day in any time zone starts within a day of its UTC midnight: read the days around it.
  const rows = await ctx.db
    .select({ doneAt: tasks.doneAt })
    .from(tasks)
    .where(
      and(
        eq(tasks.status, 'done'),
        gte(tasks.doneAt, `${addDays(day, -1)}T00:00:00.000Z`),
        lt(tasks.doneAt, `${addDays(day, 2)}T00:00:00.000Z`),
      ),
    )
  const done = rows.filter((r) => r.doneAt !== null && dayAt(ctx, r.doneAt) === day).length
  const [ticked] = await ctx.db
    .select({ n: count() })
    .from(dailyTicks)
    .where(eq(dailyTicks.day, day))
  return done + (ticked?.n ?? 0)
}

/** Rewrites each of `days` from the tables; a failure is counted, logged, and never thrown. */
async function writeDays(
  ctx: PluginContext,
  days: readonly string[],
  from: string | null,
): Promise<boolean> {
  let failed = 0
  let kind = ''
  for (const day of days) {
    try {
      const value = await doneOn(ctx, day)
      const tracked = from !== null && day >= from
      await ctx.timeline.rewriteDay(day, (w) => {
        if (tracked || value > 0) w.metric('done', value)
      })
    } catch (err) {
      failed += 1
      kind = (err as Error).name
    }
  }
  if (failed > 0) ctx.log.warn({ days: days.length, failed, kind }, 'To-do timeline not written')
  return failed === 0
}

/**
 * After a change to what was finished on `days` (a task done, reopened or deleted, a Daily item
 * ticked or unticked): each day on the timeline. A failure never fails the change: it is logged
 * with counts, and the day waits for its next change, the catch-up or `cli timeline backfill todo`.
 */
export async function keepDays(ctx: PluginContext, days: Iterable<string | null>): Promise<void> {
  const list = [...new Set(days)].filter((d): d is string => d !== null && isTimelineDay(d)).sort()
  if (list.length === 0) return
  let from: string | null
  try {
    from = await firstDay(ctx)
  } catch (err) {
    ctx.log.warn({ days: list.length, kind: (err as Error).name }, 'To-do timeline not written')
    return
  }
  await writeDays(ctx, list, from)
}

/** The owner day a stored time falls on, for keepDays(); null for none. */
export const dayOfTime = (ctx: PluginContext, at: string | null | undefined): string | null =>
  at === null || at === undefined ? null : dayAt(ctx, at)

/**
 * Brings the tracked days up to today: each one the timeline has no `done` row for, such as the
 * quiet days since the last change, or the days the hub was off. Answers whether it got through;
 * never throws.
 */
export async function catchUp(ctx: PluginContext): Promise<boolean> {
  try {
    const from = await firstDay(ctx)
    const today = ctx.dayOf(ctx.now())
    if (from === null || from > today) return true
    const have = new Set(
      (await ctx.timeline.read({ metric: 'done', from, to: today })).map((r) => r.day),
    )
    const missing = dayRange(from, today).filter((d) => !have.has(d))
    if (missing.length === 0) return true
    const ok = await writeDays(ctx, missing, from)
    if (ok) ctx.log.info({ days: missing.length }, 'To-do timeline caught up')
    return ok
  } catch (err) {
    ctx.log.warn({ kind: (err as Error).name }, 'To-do timeline not caught up')
    return false
  }
}

/**
 * The timeline's backfill: every tracked day within `range` up to today, and any day something was
 * finished on, oldest first, each from every done task and every tick.
 */
export async function backfill(ctx: PluginContext, range: TimelineRange): Promise<void> {
  const today = ctx.dayOf(ctx.now())
  const from = await firstDay(ctx)
  const done = await ctx.db
    .select({ doneAt: tasks.doneAt })
    .from(tasks)
    .where(and(eq(tasks.status, 'done'), isNotNull(tasks.doneAt)))
  const ticks = await ctx.db.select({ day: dailyTicks.day }).from(dailyTicks)
  const counts = new Map<string, number>()
  const bump = (day: string | null) => {
    if (day !== null) counts.set(day, (counts.get(day) ?? 0) + 1)
  }
  for (const r of done) bump(dayOfTime(ctx, r.doneAt))
  for (const t of ticks) bump(t.day)
  const tracked = from === null || from > today ? [] : dayRange(from, today)
  const days = [...new Set([...counts.keys(), ...tracked])]
    .filter((d) => isTimelineDay(d) && inTimelineRange(d, range))
    .sort()
  for (const day of days) {
    await ctx.timeline.rewriteDay(day, (w) => {
      w.metric('done', counts.get(day) ?? 0)
    })
  }
  ctx.log.info(
    { days: days.length, done: done.length, ticks: ticks.length },
    'To-do timeline backfilled',
  )
}
