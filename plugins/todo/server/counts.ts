// The console card's four numbers (the mini widget, Board.counts): the Backlog, what was done from
// it this week, today's done of planned, and how long the oldest Backlog task has waited. The
// board's own rows give three of them; the week's Backlog done is one small query more, as the
// glance hook reads the board too.
//
// "Done from the Backlog" is a done task with no day: marking a task done (completeTask) and
// starting its timer leave its day as it was, so one done straight from the Backlog keeps day
// null, and one moved to a day first is counted on that day, not here.
import type { PluginContext } from '@silas/sdk'
import { and, eq, gte, isNull } from 'drizzle-orm'
import type { Board } from '../contract.ts'
import { tasks } from './schema.ts'
import type { TaskRow } from './store.ts'
import { addDays } from './time.ts'

const DAY_MS = 86_400_000

/** The Monday that starts the owner week holding `day`, as the week view (ui/week.tsx) has it. */
export function weekStart(day: string): string {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay()
  return addDays(day, -((weekday + 6) % 7))
}

/** Whole owner days from `from` to `to`, never below 0. */
const daysFrom = (from: string, to: string): number =>
  Math.max(
    0,
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS),
  )

/** How many tasks were done with no day on the owner days `from` to `to`. */
export async function backlogDoneBetween(
  ctx: PluginContext,
  from: string,
  to: string,
): Promise<number> {
  // A day in any time zone starts within a day of its UTC midnight: read from the day before.
  const rows = await ctx.db
    .select({ doneAt: tasks.doneAt })
    .from(tasks)
    .where(
      and(
        eq(tasks.status, 'done'),
        isNull(tasks.day),
        gte(tasks.doneAt, `${addDays(from, -1)}T00:00:00.000Z`),
      ),
    )
  let n = 0
  for (const r of rows) {
    if (r.doneAt === null) continue
    const d = ctx.dayOf(new Date(r.doneAt))
    if (d >= from && d <= to) n++
  }
  return n
}

/** What the board already grouped that the counts read. */
export interface CountsInput {
  today: string
  /** The open tasks with no day. */
  backlog: readonly TaskRow[]
  /** Today's list: open on today, carried, and done today. */
  todayList: number
  /** Done today. */
  doneToday: number
}

export async function boardCounts(ctx: PluginContext, g: CountsInput): Promise<Board['counts']> {
  let oldest: string | null = null
  for (const t of g.backlog) if (oldest === null || t.createdAt < oldest) oldest = t.createdAt
  return {
    backlog: g.backlog.length,
    backlogDoneWeek: await backlogDoneBetween(ctx, weekStart(g.today), g.today),
    todayDone: g.doneToday,
    todayPlanned: g.todayList,
    oldestBacklogDays: oldest === null ? null : daysFrom(ctx.dayOf(new Date(oldest)), g.today),
  }
}
