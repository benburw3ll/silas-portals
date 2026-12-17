// The owner's bedtimes, one a night, kept for good in whoop_days (`bedtime_ms`) so progress shows
// over weeks and months: each fetch keeps the nights of its 9 days of cycles, and whoop.pastNights
// reads the year before them once. Logs hold counts only, never a time.
import type { PluginContext } from '@silas/sdk'
import { and, asc, gte, isNotNull, sql } from 'drizzle-orm'
import { clockAt, pastNoon, type Night } from '../bedtimes.ts'
import { days } from './schema.ts'

const MINUTE_MS = 60_000

/**
 * The write that keeps `nights`, to batch with others; none for no night. A night read again takes
 * WHOOP's newest word for it (WHOOP moves a night's start while it scores it); `past` nights only
 * fill the days that have none.
 */
export function nightWrites(ctx: PluginContext, nights: readonly Night[], past = false) {
  if (nights.length === 0) return []
  const at = ctx.now().toISOString()
  return [
    ctx.db
      .insert(days)
      .values(
        nights.map((n) => ({
          date: n.date,
          bedtimeMs: pastNoon(n.bedtime) * MINUTE_MS,
          updatedAt: at,
        })),
      )
      .onConflictDoUpdate({
        target: days.date,
        set: {
          bedtimeMs: past
            ? sql`coalesce(${days.bedtimeMs}, excluded.bedtime_ms)`
            : sql`excluded.bedtime_ms`,
          updatedAt: sql`excluded.updated_at`,
        },
      }),
  ]
}

/** The nights kept from the day `from` on, oldest first. */
export async function readNights(ctx: PluginContext, from: string): Promise<Night[]> {
  const rows = await ctx.db
    .select({ date: days.date, bedtimeMs: days.bedtimeMs })
    .from(days)
    .where(and(gte(days.date, from), isNotNull(days.bedtimeMs)))
    .orderBy(asc(days.date))
  return rows.flatMap((r) =>
    r.bedtimeMs === null ? [] : [{ date: r.date, bedtime: clockAt(r.bedtimeMs / MINUTE_MS) }],
  )
}

/** The first night kept; null with none. */
export async function firstNight(ctx: PluginContext): Promise<string | null> {
  const [row] = await ctx.db
    .select({ date: days.date })
    .from(days)
    .where(isNotNull(days.bedtimeMs))
    .orderBy(asc(days.date))
    .limit(1)
  return row?.date ?? null
}
