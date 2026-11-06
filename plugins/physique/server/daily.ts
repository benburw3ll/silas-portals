// The physique portal's daily line (ADR-0025): when the last check-in was, from its own table.
import type { PluginContext } from '@silas/sdk'
import { desc } from 'drizzle-orm'
import { checkins } from './schema.ts'

export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  const [last] = await ctx.db
    .select({ data: checkins.data })
    .from(checkins)
    .orderBy(desc(checkins.ord))
    .limit(1)
  if (last === undefined) return null
  let date: unknown
  try {
    date = (JSON.parse(last.data) as { date?: unknown }).date
  } catch {
    return null
  }
  if (typeof date !== 'string' || date === '') return null
  return date.slice(0, 10) === day ? 'Checked in.' : `Last check-in on ${date.slice(0, 10)}.`
}
