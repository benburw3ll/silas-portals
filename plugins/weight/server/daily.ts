// The weight portal's daily line and `met` (ADR-0025): whether the owner weighed in on the day,
// from its own table only.
import { dayWords, type PluginContext, type PortalKnows } from '@silas/sdk'
import { desc, eq, lte } from 'drizzle-orm'
import { entries } from './schema.ts'

/**
 * Whether a goal is met on `day`: `weighInBy` (the nudge `weight.weighIn`, #490) once that day
 * has a weigh-in. The asked day's row, never today's state.
 */
export const met: NonNullable<PortalKnows['met']> = async (want, day, ctx) => {
  if (want.name !== 'weighInBy' || typeof want.value !== 'string') return false
  const [row] = await ctx.db
    .select({ day: entries.day })
    .from(entries)
    .where(eq(entries.day, day))
    .limit(1)
  return row !== undefined
}

export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  const [last] = await ctx.db
    .select({ day: entries.day })
    .from(entries)
    .where(lte(entries.day, day))
    .orderBy(desc(entries.day))
    .limit(1)
  if (last === undefined) return null
  if (last.day === day) return 'Weighed in.'
  // "Yet" only while the day is still going: a past day is over (#108).
  const live = day === ctx.dayOf()
  const none = live ? 'No weigh-in yet' : 'No weigh-in'
  // In words, never a day key (#1442): "yesterday" on today's line, else "Mon, Dec 1".
  const when = dayWords(last.day, live ? day : undefined)
  return `${none}; the last was ${when === 'yesterday' ? when : `on ${when}`}.`
}

/** Whether the owner used the portal on `day` (#513): a weigh-in that day. */
export const active: NonNullable<PortalKnows['active']> = async (day, ctx) => {
  const [row] = await ctx.db
    .select({ day: entries.day })
    .from(entries)
    .where(eq(entries.day, day))
    .limit(1)
  return row !== undefined
}
