// The Quit That portal's daily line (ADR-0025): what the day's log holds, counts only, from its
// own table. The step-down plan stays in its own tables.
import type { PluginContext } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { entries } from './schema.ts'

export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  const rows = await ctx.db.select({ kind: entries.kind }).from(entries).where(eq(entries.day, day))
  if (rows.length === 0) return 'Nothing logged yet.'
  const had = rows.filter((r) => r.kind === 'had').length
  return `Logged: ${String(had)} had, ${String(rows.length - had)} waited out.`
}
