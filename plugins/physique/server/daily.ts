// The physique portal's daily line (ADR-0025): when the last check-in on or before the day was,
// and a candid photo on the day (#682), from its own table. A later check-in never counts for an earlier day (#108). On the day a
// weekly read of body change lands (#942), the line is the trend in numbers instead, with no AI.
import { dayWords, type PluginContext } from '@silas/sdk'
import { desc } from 'drizzle-orm'
import { loadProgress } from './progress.ts'
import { checkins, progressReads } from './schema.ts'

/**
 * An entry's date (YYYY-MM-DD) and kind (#682: only "candid" is candid, so an entry from before
 * kinds is a check-in), or null when its data has no date.
 */
function entryOf(data: string): { date: string; candid: boolean } | null {
  try {
    const e = JSON.parse(data) as { date?: unknown; kind?: unknown }
    return typeof e.date === 'string' && e.date !== ''
      ? { date: e.date.slice(0, 10), candid: e.kind === 'candid' }
      : null
  } catch {
    return null
  }
}

/** The trend line as of `day` when a read was saved on that day (the owner's), else null. */
async function trendOnReadDay(day: string, ctx: PluginContext): Promise<string | null> {
  const reads = await ctx.db.select({ judgedAt: progressReads.judgedAt }).from(progressReads)
  if (!reads.some((r) => ctx.dayOf(new Date(r.judgedAt)) === day)) return null
  const { line } = await loadProgress(ctx, { asOf: day, weeks: 1 })
  return line === '' ? null : line
}

export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  const trend = await trendOnReadDay(day, ctx)
  if (trend !== null) return trend
  // Check-ins are few (one a week or so), so the dates are read here, newest first.
  const rows = await ctx.db
    .select({ data: checkins.data })
    .from(checkins)
    .orderBy(desc(checkins.ord))
  const entries = rows.flatMap((r) => {
    const e = entryOf(r.data)
    return e !== null && e.date <= day ? [e] : []
  })
  // The day's check-in, or the last one before it; a candid photo on the day says so too.
  const checkin = entries.find((e) => !e.candid)?.date
  const parts: string[] = []
  if (checkin === day) parts.push('Checked in.')
  else if (checkin !== undefined) {
    // In words, never a day key (#1442): "yesterday" on today's line, else "Mon, Dec 1".
    const when = dayWords(checkin, day === ctx.dayOf() ? day : undefined)
    parts.push(`Last check-in ${when === 'yesterday' ? when : `on ${when}`}.`)
  }
  if (entries.some((e) => e.candid && e.date === day)) parts.push('Candid photo.')
  return parts.length === 0 ? null : parts.join(' ')
}
