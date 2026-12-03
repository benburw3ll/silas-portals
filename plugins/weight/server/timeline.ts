// Weight on the shared timeline (#105, ADR-0086): each owner day weight_entries holds, as the
// day's `weight` in kg (the table keeps lbs) and a `logged` moment at the time the weigh-in was
// saved, when its row has one. A copy rewritten whole from the table, so a log, a replace and a
// backfill all leave the same rows. Logs hold days and counts, never a weight.
import { isTimelineDay, type PluginContext, type TimelineRange } from '@silas/sdk'
import { and, asc, eq, gte, lte, type SQL } from 'drizzle-orm'
import { entries } from './schema.ts'
import { KG_PER_LB } from './stats.ts'

/** A day's row as the timeline reads it. */
interface Held {
  lbs: number
  /** When it was saved, UTC; null for a v0.1 row with no time, which gets no moment. */
  at: string | null
}

const held = { lbs: entries.lbs, at: entries.loggedAt }

/** Lbs in kg to the gram: the table's 0.1 lb is about 45 g, so the rounding loses nothing. */
export const kgOf = (lbs: number): number => Math.round(lbs * KG_PER_LB * 1000) / 1000

async function writeRow(ctx: PluginContext, day: string, row: Held | undefined): Promise<void> {
  await ctx.timeline.rewriteDay(day, (w) => {
    if (row === undefined) return
    w.metric('weight', kgOf(row.lbs))
    if (row.at !== null) w.event('logged', { at: row.at })
  })
}

/** Rewrites `day` from its weigh-in; a day with none holds nothing. */
export async function writeDay(ctx: PluginContext, day: string): Promise<void> {
  const [row] = await ctx.db.select(held).from(entries).where(eq(entries.day, day))
  await writeRow(ctx, day, row)
}

/**
 * After a weigh-in is saved: its day on the timeline. A failure never fails the save: it is
 * logged with the day and the error's kind, and the day waits for its next weigh-in or
 * `cli timeline backfill weight`.
 */
export async function afterSave(ctx: PluginContext, day: string): Promise<void> {
  try {
    await writeDay(ctx, day)
  } catch (err) {
    ctx.log.warn({ day, kind: (err as Error).name }, 'weight timeline not written')
  }
}

/** The timeline's backfill: every day weight_entries holds within `range`, oldest first. */
export async function backfill(ctx: PluginContext, range: TimelineRange): Promise<void> {
  const where: SQL[] = []
  if (range.from !== undefined) where.push(gte(entries.day, range.from))
  if (range.to !== undefined) where.push(lte(entries.day, range.to))
  const rows = await ctx.db
    .select({ day: entries.day, ...held })
    .from(entries)
    .where(and(...where))
    .orderBy(asc(entries.day))
  // A day key that isn't a calendar day (none should be) is skipped, not the whole backfill.
  const days = rows.filter((r) => isTimelineDay(r.day))
  for (const row of days) await writeRow(ctx, row.day, row)
  ctx.log.info(
    { days: days.length, skipped: rows.length - days.length },
    'weight timeline backfilled',
  )
}
