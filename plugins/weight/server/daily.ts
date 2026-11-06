// The weight portal's daily line (ADR-0025): whether the owner weighed in on the day, from its
// own table only.
import type { PluginContext } from '@silas/sdk'
import { desc, lte } from 'drizzle-orm'
import { entries } from './schema.ts'

export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  const [last] = await ctx.db
    .select({ day: entries.day })
    .from(entries)
    .where(lte(entries.day, day))
    .orderBy(desc(entries.day))
    .limit(1)
  if (last === undefined) return null
  return last.day === day ? 'Weighed in.' : `No weigh-in yet; the last was on ${last.day}.`
}
