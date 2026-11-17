// The gratitude portal's daily line and `met` (ADR-0025): how many entries the day has, from its
// own table.
import type { PluginContext, PortalKnows } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { entries } from './schema.ts'

/**
 * Whether a goal is met on `day`: `entryBy` (the nudge `gratitude.entry`, #490) once that day
 * has at least one entry. The asked day's rows, never today's state.
 */
export const met: NonNullable<PortalKnows['met']> = async (want, day, ctx) => {
  if (want.name !== 'entryBy' || typeof want.value !== 'string') return false
  const [row] = await ctx.db
    .select({ id: entries.id })
    .from(entries)
    .where(eq(entries.day, day))
    .limit(1)
  return row !== undefined
}

export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  const n = (
    await ctx.db.selectDistinct({ slot: entries.slot }).from(entries).where(eq(entries.day, day))
  ).length
  // "Yet" only while the day is still going: a past day is over (#108).
  if (n === 0) return day === ctx.dayOf() ? 'No gratitude entries yet.' : 'No gratitude entries.'
  return `${String(n)} gratitude ${n === 1 ? 'entry' : 'entries'}.`
}

/** Whether the owner used the portal on `day` (#513): an entry that day. */
export const active: NonNullable<PortalKnows['active']> = async (day, ctx) => {
  const [row] = await ctx.db
    .select({ id: entries.id })
    .from(entries)
    .where(eq(entries.day, day))
    .limit(1)
  return row !== undefined
}
