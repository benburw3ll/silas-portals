// WHOOP's days (whoop.days): a day's recovery, strain and sleep, kept from each snapshot stored,
// so another portal's calendar (Meal's, through core) reads a range of days. No fetch of its own:
// the rows come from the snapshots the 15-minute fetch, whoop.refresh and the sign-in store. Logs
// hold counts only, never a value.
import type { PluginContext } from '@silas/sdk'
import { and, asc, gte, lte, sql } from 'drizzle-orm'
import type { Data } from '../contract.ts'
import { days } from './schema.ts'

/** A day as whoop.days gives it: each number null when WHOOP has none for it. */
export interface DayRow {
  date: string
  recovery: number | null
  strain: number | null
  sleepHours: number | null
  sleepPct: number | null
}

/**
 * The days a snapshot holds. Recovery and strain come from its 7-day history: a day per WHOOP
 * cycle, dated by the local date the cycle started on (server/snapshot.ts, as v0.1's WHistory).
 * The snapshot keeps one sleep, the last main sleep (naps skipped), and it goes on the history day
 * of the latest recovery's cycle, with that recovery: WHOOP opens a cycle when the owner falls
 * asleep and scores the cycle's recovery from that night's sleep, so the two share a day. With no
 * history day for that cycle, the sleep is kept nowhere. A day with no number at all is left out.
 */
export function daysOf(data: Data): DayRow[] {
  const cycle = data.recovery.cycle_id
  const latest =
    cycle === null
      ? undefined
      : data.history.find((h) => h.cycle_id !== null && String(h.cycle_id) === String(cycle))
  return data.history
    .map((h) => {
      const own = h === latest
      return {
        date: h.date,
        recovery: h.recovery ?? (own ? data.recovery.score : null),
        strain: h.strain,
        sleepHours: own ? data.sleep.hours_slept : null,
        sleepPct: own ? data.sleep.performance_pct : null,
      }
    })
    .filter(
      (d) =>
        d.recovery !== null || d.strain !== null || d.sleepHours !== null || d.sleepPct !== null,
    )
}

/**
 * The writes that keep a snapshot's days, to batch with the snapshot itself. A number already kept
 * is never overwritten with null: a day still being scored, or one a later snapshot no longer
 * holds the sleep of, keeps what an earlier snapshot gave it.
 */
export function dayWrites(ctx: PluginContext, data: Data) {
  const at = ctx.now().toISOString()
  return daysOf(data).map((d) =>
    ctx.db
      .insert(days)
      .values({ ...d, updatedAt: at })
      .onConflictDoUpdate({
        target: days.date,
        set: {
          recovery: sql`coalesce(excluded.recovery, ${days.recovery})`,
          strain: sql`coalesce(excluded.strain, ${days.strain})`,
          sleepHours: sql`coalesce(excluded.sleep_hours, ${days.sleepHours})`,
          sleepPct: sql`coalesce(excluded.sleep_pct, ${days.sleepPct})`,
          updatedAt: sql`excluded.updated_at`,
        },
      }),
  )
}

/** The days kept from `from` to `to`, both included, oldest first. */
export async function readDays(ctx: PluginContext, from: string, to: string): Promise<DayRow[]> {
  return await ctx.db
    .select({
      date: days.date,
      recovery: days.recovery,
      strain: days.strain,
      sleepHours: days.sleepHours,
      sleepPct: days.sleepPct,
    })
    .from(days)
    .where(and(gte(days.date, from), lte(days.date, to)))
    .orderBy(asc(days.date))
}
