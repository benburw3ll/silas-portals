// The Quit That portal's daily line (ADR-0025): what the day's log holds, counts only, from its
// own table. The step-down plan stays in its own tables. It is the portal's line on the rail and
// its Glance tile too (the free line, #1272), so on a day with nothing logged yet it says where the
// first habit stands, as its row does (#1303), and "Nothing logged yet." only with no habit.
import type { PluginContext } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { dayStanding } from '../shared.ts'
import { active as tracked, daysOf } from './habits.ts'
import { entries } from './schema.ts'

export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  const rows = await ctx.db.select({ kind: entries.kind }).from(entries).where(eq(entries.day, day))
  if (rows.length === 0) {
    // "Yet" only while the day is still going: a past day is over (#108).
    if (day !== ctx.dayOf()) return 'Nothing logged.'
    const [first] = await tracked(ctx)
    if (first === undefined) return 'Nothing logged yet.'
    const [today] = await daysOf(ctx, first, day, day)
    return `${first.name}: ${dayStanding(today?.total ?? 0, today?.limit ?? null)}.`
  }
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
