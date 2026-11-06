// The meal portal's daily line (ADR-0025): how much of the day's plan is checked off, from its
// own table.
import type { PluginContext } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { checks } from './schema.ts'

export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  const rows = await ctx.db.select({ done: checks.done }).from(checks).where(eq(checks.day, day))
  if (rows.length === 0) return null
  const done = rows.filter((r) => r.done).length
  return `${String(done)} of ${String(rows.length)} meal items checked off.`
}
