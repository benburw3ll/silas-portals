// meal.recent: what the widget's History tab shows. Four weeks of days, Monday first, from the
// ended days' records, plus a few of meal.history's stats over the same weeks. No AI.
import { z } from 'zod'
import { DAYS, type Recent } from '../contract.ts'
import { historyStats } from './stats.ts'
import { addDays, mondayOf, optionalForPerfect, weekdayOf, type Entry, type Tick } from './week.ts'

const WEEKS = 4
const LATELY = 5

const Logged = z.object({
  date: z
    .string()
    .transform((d) => d.slice(0, 10))
    .pipe(z.iso.date()),
  perfect: z.boolean().catch(false),
  dueCount: z.number().catch(0),
  doneCount: z.number().catch(0),
  missed: z.array(z.string()).catch([]),
})

export function recentOf(input: {
  /** The meal day in progress. */
  today: string
  records: readonly unknown[]
  /** What's due on it, and its ticks, for its live count. */
  due: readonly Entry[]
  ticks: ReadonlyMap<string, Tick>
  /** The fail days' dates: a past one shows as a fail day, logged or not. */
  failed: ReadonlySet<string>
}): Recent {
  const { today } = input
  const first = addDays(mondayOf(today), -7 * (WEEKS - 1))
  // A day ended twice counts once, with its last record.
  const byDate = new Map<string, z.output<typeof Logged>>()
  for (const raw of input.records) {
    const r = Logged.safeParse(raw)
    if (r.success && r.data.date >= first && r.data.date < today) byDate.set(r.data.date, r.data)
  }
  const need = input.due.filter((e) => !optionalForPerfect(e))
  const days = Array.from({ length: WEEKS * DAYS.length }, (_, i) => {
    const date = addDays(first, i)
    const day = weekdayOf(date)
    if (date === today) {
      const done = need.filter((e) => input.ticks.get(e.id)?.done === true).length
      return { date, day, state: 'today' as const, done, due: need.length }
    }
    if (date > today) return { date, day, state: 'future' as const, done: null, due: null }
    const r = byDate.get(date)
    if (input.failed.has(date)) {
      return {
        date,
        day,
        state: 'failed' as const,
        done: r?.doneCount ?? null,
        due: r?.dueCount ?? null,
      }
    }
    if (r === undefined) return { date, day, state: 'untracked' as const, done: null, due: null }
    const state = r.perfect ? 'perfect' : r.doneCount > 0 ? 'partial' : 'missed'
    return { date, day, state, done: r.doneCount, due: r.dueCount } as const
  })
  const stats = historyStats(input.records, first, addDays(today, -1))
  // From the weekdays' counts, which hold every day's non-optional items: `items` is cut at 60
  // and to the tool result's size, so a long plan's oldest items would drop out of the share.
  const due = stats.weekdays.reduce((n, w) => n + w.due, 0)
  const done = stats.weekdays.reduce((n, w) => n + w.done, 0)
  return {
    today,
    days,
    perfectDays: stats.perfectDays,
    bestStreak: stats.bestStreak,
    donePct: due === 0 ? null : Math.round((done / due) * 100),
    missedMost: stats.missedMost.slice(0, 3),
    lately: [...byDate.values()]
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, LATELY)
      .map((r) => ({
        date: r.date,
        day: weekdayOf(r.date),
        perfect: r.perfect,
        done: r.doneCount,
        due: r.dueCount,
        missed: r.missed,
      })),
  }
}
