// The lights portal's daily line (ADR-0025): which rooms were last seen on, by name, from its own
// table; it never asks the bridge. Rooms only, as the body counts them (#584): a zone's lights
// already belong to rooms, and a row with no type yet waits for the next poll. The table holds
// only now, so a past day has no line: the daily summary would otherwise store today's rooms
// under it (#108).
import type { PluginContext } from '@silas/sdk'
import { asc, eq } from 'drizzle-orm'
import { onSince } from './schema.ts'

/** The most rooms the line names; more are "and N more". */
const NAMED = 3

/** "Office", "Office and Bedroom", "Office, Bedroom and Den", "Office, Bedroom, Den and 2 more". */
export function roomList(names: readonly string[]): string {
  if (names.length <= 1) return names.join('')
  if (names.length <= NAMED) return `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`
  return `${names.slice(0, NAMED).join(', ')} and ${String(names.length - NAMED)} more`
}

export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  if (day !== ctx.dayOf()) return null
  const rows = await ctx.db
    .select({ name: onSince.name })
    .from(onSince)
    .where(eq(onSince.type, 'Room'))
    .orderBy(asc(onSince.since), asc(onSince.name))
  return rows.length === 0 ? null : `Lights on in ${roomList(rows.map((r) => r.name))}.`
}
