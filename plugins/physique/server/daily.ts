// The physique portal's daily line (ADR-0025): when the last check-in on or before the day was,
// from its own table. A later check-in never counts for an earlier day (#108). On the day a
// weekly read of body change lands (#942), the line is the trend in numbers instead, with no AI.
import type { PluginContext } from '@silas/sdk'
import { desc } from 'drizzle-orm'
import { loadProgress } from './progress.ts'
import { checkins, progressReads } from './schema.ts'

/** A check-in's date (YYYY-MM-DD), or null when its data has none. */
function dateOf(data: string): string | null {
  try {
    const date = (JSON.parse(data) as { date?: unknown }).date
    return typeof date === 'string' && date !== '' ? date.slice(0, 10) : null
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
  const date = rows.map((r) => dateOf(r.data)).find((d) => d !== null && d <= day)
  if (date === undefined || date === null) return null
  return date === day ? 'Checked in.' : `Last check-in on ${date}.`
}
