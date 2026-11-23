// The history: what was done and what was dropped. Tasks are never deleted when they leave the
// list (a done one stays done, a dropped one stays dropped), so the numbers here are counts over
// todo_tasks, and the past tasks are its rows, each with the minutes its timers ran (from
// todo_sessions). Deterministic, no AI.
import type { PluginContext } from '@silas/sdk'
import { and, desc, eq, gte, inArray, isNotNull, ne, sql } from 'drizzle-orm'
import type { History } from '../contract.ts'
import { sessions, tasks } from './schema.ts'
import { allAreas, taskView, toTask } from './store.ts'
import { addDays, minutesBetween } from './time.ts'

/** The days "this week" counts: today and the six before it. */
const WEEK_DAYS = 7

export async function loadHistory(
  ctx: PluginContext,
  limit: number,
  status?: 'done' | 'dropped',
): Promise<History> {
  const now = ctx.now()
  const today = ctx.dayOf(now)
  const known = new Set((await allAreas(ctx)).map((a) => a.id))

  const counts = await ctx.db
    .select({ areaId: tasks.areaId, status: tasks.status, n: sql<number>`count(*)` })
    .from(tasks)
    .groupBy(tasks.areaId, tasks.status)
  const tally = new Map<string | null, { open: number; done: number; dropped: number }>()
  for (const c of counts) {
    // A task whose category was deleted counts with the ones in none.
    const key = c.areaId !== null && known.has(c.areaId) ? c.areaId : null
    const row = tally.get(key) ?? { open: 0, done: 0, dropped: 0 }
    if (c.status === 'done') row.done += c.n
    else if (c.status === 'dropped') row.dropped += c.n
    else row.open += c.n
    tally.set(key, row)
  }
  const byArea = [...tally.entries()]
    .map(([areaId, n]) => ({ areaId, ...n }))
    .sort((a, b) => b.done - a.done || b.open - a.open)
  const sum = (pick: (n: { open: number; done: number; dropped: number }) => number) =>
    byArea.reduce((total, a) => total + pick(a), 0)

  // A day in any time zone starts within a day of its UTC midnight: read from the day before.
  const first = addDays(today, -(WEEK_DAYS - 1))
  const recent = await ctx.db
    .select({ doneAt: tasks.doneAt })
    .from(tasks)
    .where(and(eq(tasks.status, 'done'), gte(tasks.doneAt, `${addDays(first, -1)}T00:00:00.000Z`)))
  const doneDays = recent.flatMap((r) => (r.doneAt === null ? [] : [ctx.dayOf(new Date(r.doneAt))]))

  const past = await ctx.db
    .select()
    .from(tasks)
    .where(status === undefined ? ne(tasks.status, 'open') : eq(tasks.status, status))
    .orderBy(desc(sql`coalesce(${tasks.doneAt}, ${tasks.droppedAt})`), desc(tasks.id))
    .limit(limit)

  // The minutes of every ended work block on each of them.
  const spent = new Map<string, number>()
  if (past.length > 0) {
    const blocks = await ctx.db
      .select({
        taskId: sessions.taskId,
        startedAt: sessions.startedAt,
        endedAt: sessions.endedAt,
      })
      .from(sessions)
      .where(
        and(
          eq(sessions.kind, 'work'),
          isNotNull(sessions.endedAt),
          inArray(
            sessions.taskId,
            past.map((t) => t.id),
          ),
        ),
      )
    for (const b of blocks) {
      if (b.taskId === null || b.endedAt === null) continue
      spent.set(b.taskId, (spent.get(b.taskId) ?? 0) + minutesBetween(b.startedAt, b.endedAt))
    }
  }

  const view = await taskView(ctx)
  return {
    at: now.toISOString(),
    day: today,
    totals: {
      open: sum((n) => n.open),
      doneToday: doneDays.filter((d) => d === today).length,
      doneWeek: doneDays.filter((d) => d >= first && d <= today).length,
      doneAll: sum((n) => n.done),
      droppedAll: sum((n) => n.dropped),
    },
    byArea,
    tasks: past.map((t) => ({ ...toTask(t, view), spentMinutes: spent.get(t.id) ?? 0 })),
  }
}
