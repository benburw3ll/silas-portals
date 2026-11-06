// The gratitude portal's daily line (ADR-0025): how many entries the day has, from its own table.
import type { PluginContext } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { entries } from './schema.ts'

export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  const n = (
    await ctx.db.selectDistinct({ slot: entries.slot }).from(entries).where(eq(entries.day, day))
  ).length
  return n === 0
    ? 'No gratitude entries yet.'
    : `${String(n)} gratitude ${n === 1 ? 'entry' : 'entries'}.`
}
