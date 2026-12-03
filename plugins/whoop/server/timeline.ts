// WHOOP on the shared timeline (#105, ADR-0086): each day whoop_days keeps, as four metrics on
// that day (the day woken into, server/days.ts), in the catalog's units: recovery and sleep
// performance in percent, strain as WHOOP's own 0-21 score, sleep in ms. A copy rewritten whole
// from the table, so a fetch, a backfill and a re-run all leave the same rows. No call to WHOOP:
// the rows come from the table only. Logs hold counts, never a value.
import type { PluginContext, TimelineRange } from '@silas/sdk'
import { and, asc, gte, lte, type SQL } from 'drizzle-orm'
import { readDays, type DayRow } from './days.ts'
import { days } from './schema.ts'

const MS_PER_HOUR = 3_600_000

/** Rewrites `day` from its row (none: the day holds nothing). */
async function writeRow(ctx: PluginContext, day: string, row: DayRow | undefined): Promise<void> {
  await ctx.timeline.rewriteDay(day, (w) => {
    if (row === undefined) return
    if (row.recovery !== null) w.metric('recovery', row.recovery)
    if (row.strain !== null) w.metric('strain', row.strain)
    if (row.sleepHours !== null) w.metric('sleep', Math.round(row.sleepHours * MS_PER_HOUR))
    if (row.sleepPct !== null) w.metric('sleep_performance', row.sleepPct)
  })
}

/** What whoop_days holds for `dates` now, by date. */
export async function heldDays(
  ctx: PluginContext,
  dates: readonly string[],
): Promise<Map<string, DayRow>> {
  const sorted = [...dates].sort()
  const from = sorted[0]
  const to = sorted.at(-1)
  if (from === undefined || to === undefined) return new Map()
  return new Map((await readDays(ctx, from, to)).map((r) => [r.date, r]))
}

const same = (a: DayRow | undefined, b: DayRow | undefined): boolean =>
  a?.recovery === b?.recovery &&
  a?.strain === b?.strain &&
  a?.sleepHours === b?.sleepHours &&
  a?.sleepPct === b?.sleepPct

/**
 * After a snapshot's days are stored: rewrites each of `dates` whose row differs from `before`
 * (heldDays() read ahead of the write). A failure never fails the fetch: it is logged with counts
 * and the day waits for its next change or `cli timeline backfill whoop`.
 */
export async function rewriteChanged(
  ctx: PluginContext,
  dates: readonly string[],
  before: Map<string, DayRow>,
): Promise<void> {
  if (dates.length === 0) return
  const after = await heldDays(ctx, dates)
  const changed = dates.filter((d) => !same(before.get(d), after.get(d)))
  let failed = 0
  let kind = ''
  for (const day of changed) {
    try {
      await writeRow(ctx, day, after.get(day))
    } catch (err) {
      failed += 1
      kind = (err as Error).name
    }
  }
  if (failed > 0) {
    ctx.log.warn({ days: changed.length, failed, kind }, 'WHOOP timeline not written')
  }
}

/** The timeline's backfill: every day whoop_days keeps within `range`, oldest first. */
export async function backfill(ctx: PluginContext, range: TimelineRange): Promise<void> {
  const where: SQL[] = []
  if (range.from !== undefined) where.push(gte(days.date, range.from))
  if (range.to !== undefined) where.push(lte(days.date, range.to))
  const rows = await ctx.db
    .select({
      date: days.date,
      recovery: days.recovery,
      strain: days.strain,
      sleepHours: days.sleepHours,
      sleepPct: days.sleepPct,
    })
    .from(days)
    .where(and(...where))
    .orderBy(asc(days.date))
  for (const row of rows) await writeRow(ctx, row.date, row)
  ctx.log.info({ days: rows.length }, 'WHOOP timeline backfilled')
}
