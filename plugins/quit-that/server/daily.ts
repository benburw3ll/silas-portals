// The Quit That portal's daily line (ADR-0025): what the day's log holds, counts only, from its
// own table. The step-down plan stays in its own tables.
import type { PluginContext } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { entries } from './schema.ts'

export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  const rows = await ctx.db.select({ kind: entries.kind }).from(entries).where(eq(entries.day, day))
  // "Yet" only while the day is still going: a past day is over (#108).
  if (rows.length === 0) return day === ctx.dayOf() ? 'Nothing logged yet.' : 'Nothing logged.'
  const had = rows.filter((r) => r.kind === 'had').length
  return `Logged: ${String(had)} had, ${String(rows.length - had)} waited out.`
}

/** Whether the owner used the portal on `day` (#513): a use or an urge waited out logged then. */
export async function active(day: string, ctx: PluginContext): Promise<boolean> {
  const [row] = await ctx.db
    .select({ id: entries.id })
    .from(entries)
    .where(eq(entries.day, day))
    .limit(1)
  return row !== undefined
}
