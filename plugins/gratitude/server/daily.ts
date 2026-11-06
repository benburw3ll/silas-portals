// The gratitude portal's daily line (ADR-0025): how many entries the day has, from its own table.
import type { PluginContext } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { entries } from './schema.ts'

export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  const n = (
    await ctx.db.selectDistinct({ slot: entries.slot }).from(entries).where(eq(entries.day, day))
  ).length
  // "Yet" only while the day is still going: a past day is over (#108).
  if (n === 0) return day === ctx.dayOf() ? 'No gratitude entries yet.' : 'No gratitude entries.'
  return `${String(n)} gratitude ${n === 1 ? 'entry' : 'entries'}.`
}
