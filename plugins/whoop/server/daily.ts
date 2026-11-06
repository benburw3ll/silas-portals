// The WHOOP portal's daily line (ADR-0025): when its data was last saved by the end of the day,
// from its own table; it never asks WHOOP. The table keeps the latest snapshot only, so a day
// before it has no line rather than a later refresh's (#108).
import type { PluginContext } from '@silas/sdk'
import { desc } from 'drizzle-orm'
import { snapshots } from './schema.ts'

export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  const [last] = await ctx.db
    .select({ savedAt: snapshots.savedAt })
    .from(snapshots)
    .orderBy(desc(snapshots.savedAt))
    .limit(1)
  if (last === undefined) return null
  const saved = ctx.dayOf(new Date(last.savedAt))
  if (saved > day) return null
  return saved === day ? 'WHOOP data refreshed.' : `WHOOP data last refreshed on ${saved}.`
}
