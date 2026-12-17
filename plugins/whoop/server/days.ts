// WHOOP's days (whoop.days): a day's recovery, strain and sleep, kept from each snapshot stored,
// so another portal's calendar (Meal's, through core) reads a range of days. No fetch of its own:
// the rows come from the snapshots the 15-minute fetch, whoop.refresh and the sign-in store. Logs
// hold counts only, never a value.
import type { PluginContext } from '@silas/sdk'
import { and, asc, gte, lte, sql, type SQL } from 'drizzle-orm'
import type { Data } from '../contract.ts'
import { days } from './schema.ts'

/** A row as whoop_days keeps it: the day's scores and the night's bedtime (server/nights.ts). */
export interface KeptDay extends DayRow {
  /** Past noon the day before, in ms; null when WHOOP has no night for it. */
  bedtimeMs: number | null
}

/** A day as whoop.days gives it: each number null when WHOOP has none for it. */
export interface DayRow {
  date: string
  recovery: number | null
  strain: number | null
  sleepHours: number | null
  sleepPct: number | null
}

/**
 * The days a snapshot holds. Recovery and strain come from its 7-day history, a day per WHOOP
 * cycle, each kept on the day the owner woke into from the cycle's night (`day`: its local start
 * plus 12 hours, server/snapshot.ts), never on the date it started: WHOOP starts a cycle at sleep
 * onset, so a night begun before midnight would put the morning's recovery and the day's strain
 * on the day before. A history day with no `day` (one with no cycle, or a snapshot stored before
 * the rule) is skipped, so no row is ever kept by its start date. The snapshot keeps one sleep,
 * the last main sleep (naps skipped), and it goes on the day of the latest recovery's cycle, with
 * that recovery: WHOOP scores a cycle's recovery from the night's sleep that opens it. Only when
 * the sleep opens that same cycle, though: a fetch can read the recovery before WHOOP makes the
 * night's one and the sleep after it scores the night, and that sleep would land on the day
 * before for good (a kept number is never overwritten with null). A sleep with no `cycle_id` (a
 * snapshot stored before it was added) goes on the recovery's day as before. Two cycles on one
 * day (a nap read as a cycle) give the later one's numbers, a null never over a number. A day
 * with no number at all is left out.
 */
export function daysOf(data: Data): DayRow[] {
  const cycle = data.recovery.cycle_id
  const latest =
    cycle === null
      ? undefined
      : data.history.find((h) => h.cycle_id !== null && String(h.cycle_id) === String(cycle))
  const sleptOn = data.sleep.cycle_id
  const sleepIsOwn =
    sleptOn === undefined || (sleptOn !== null && String(sleptOn) === String(cycle))
  const byDay = new Map<string, DayRow>()
  for (const h of data.history) {
    if (h.day === undefined) continue
    const own = h === latest
    const row = {
      date: h.day,
      recovery: h.recovery ?? (own ? data.recovery.score : null),
      strain: h.strain,
      sleepHours: own && sleepIsOwn ? data.sleep.hours_slept : null,
      sleepPct: own && sleepIsOwn ? data.sleep.performance_pct : null,
    }
    const was = byDay.get(h.day)
    byDay.set(
      h.day,
      was === undefined
        ? row
        : {
            date: h.day,
            recovery: row.recovery ?? was.recovery,
            strain: row.strain ?? was.strain,
            sleepHours: row.sleepHours ?? was.sleepHours,
            sleepPct: row.sleepPct ?? was.sleepPct,
          },
    )
  }
  return [...byDay.values()].filter(hasScore)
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

/** Whether a kept day holds a score: one kept for its bedtime alone doesn't. */
export const hasScore = (d: DayRow): boolean =>
  d.recovery !== null || d.strain !== null || d.sleepHours !== null || d.sleepPct !== null

/** The days kept from `from` to `to`, both included, oldest first; every day with no ends. */
export async function readDays(ctx: PluginContext, from?: string, to?: string): Promise<KeptDay[]> {
  const ends: SQL[] = []
  if (from !== undefined) ends.push(gte(days.date, from))
  if (to !== undefined) ends.push(lte(days.date, to))
  return await ctx.db
    .select({
      date: days.date,
      recovery: days.recovery,
      strain: days.strain,
      sleepHours: days.sleepHours,
      sleepPct: days.sleepPct,
      bedtimeMs: days.bedtimeMs,
    })
    .from(days)
    .where(and(...ends))
    .orderBy(asc(days.date))
}
