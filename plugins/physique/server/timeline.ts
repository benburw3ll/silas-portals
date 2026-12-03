// Physique on the shared timeline (#105, ADR-0086): one `physique.checkin` event per check-in, at
// its time, on its date. Never its photos, note, scores or weight (Weight owns weight), and never
// a candid photo, which isn't a check-in (#682). A copy rewritten whole from physique_checkins,
// so a save, a backfill and a re-run all leave the same rows. Logs hold counts, never an entry.
import { inTimelineRange, isTimelineDay, type PluginContext, type TimelineRange } from '@silas/sdk'
import { asc } from 'drizzle-orm'
import { kindOf, localIso, type Entry } from './files.ts'
import { checkins } from './schema.ts'

interface Moment {
  day: string
  at: string
}

/** A time with its offset or Z, so it reads the same on any machine. */
const ZONED = /(?:Z|[+-]\d{2}:\d{2})$/

/**
 * When a check-in was saved, in UTC: its `saved_at` (local time with its offset, as v0.1 wrote
 * it), else noon of its day in the owner's zone, for v0.1's entries from before `saved_at`.
 */
function atOf(ctx: PluginContext, entry: Entry, day: string): string {
  const saved =
    typeof entry.saved_at === 'string' && ZONED.test(entry.saved_at)
      ? Date.parse(entry.saved_at)
      : Number.NaN
  if (!Number.isNaN(saved)) return new Date(saved).toISOString()
  const offset = localIso(new Date(`${day}T12:00:00.000Z`), ctx.owner().timeZone).slice(-6)
  return new Date(`${day}T12:00:00.000${offset}`).toISOString()
}

/** Every check-in's day and time, in the table's order; an entry with no calendar date is left out. */
async function moments(ctx: PluginContext): Promise<Moment[]> {
  const rows = await ctx.db
    .select({ data: checkins.data })
    .from(checkins)
    .orderBy(asc(checkins.ord))
  const out: Moment[] = []
  for (const row of rows) {
    const entry = JSON.parse(row.data) as Entry
    const day = String(entry.date).slice(0, 10)
    if (kindOf(entry) !== 'checkin' || !isTimelineDay(day)) continue
    out.push({ day, at: atOf(ctx, entry, day) })
  }
  return out
}

async function rewrite(ctx: PluginContext, day: string, all: readonly Moment[]): Promise<void> {
  await ctx.timeline.rewriteDay(day, (w) => {
    for (const m of all) if (m.day === day) w.event('checkin', { at: m.at })
  })
}

/**
 * Rewrites `day` after a check-in on it was saved. A failure never fails the save: it is logged
 * and the day waits for its next check-in or `cli timeline backfill physique`.
 */
export async function keepDay(ctx: PluginContext, day: string): Promise<void> {
  try {
    await rewrite(ctx, day, await moments(ctx))
  } catch (err) {
    ctx.log.warn({ kind: (err as Error).name }, 'Physique timeline not written')
  }
}

/** The timeline's backfill: every day with a check-in within `range`, oldest first. */
export async function backfill(ctx: PluginContext, range: TimelineRange): Promise<void> {
  const all = await moments(ctx)
  const days = [...new Set(all.map((m) => m.day))].filter((d) => inTimelineRange(d, range)).sort()
  for (const day of days) await rewrite(ctx, day, all)
  ctx.log.info({ days: days.length, checkins: all.length }, 'Physique timeline backfilled')
}
