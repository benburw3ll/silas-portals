// The lights portal's daily line (ADR-0025): how many rooms were last seen on, from its own
// table; it never asks the bridge. Rooms only, as the body counts them (#584): a zone's lights
// already belong to rooms, and a row with no type yet waits for the next poll. The table holds
// only now, so a past day has no line: the daily summary would otherwise store today's rooms
// under it (#108).
import type { PluginContext } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { onSince } from './schema.ts'

export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  if (day !== ctx.dayOf()) return null
  const n = (
    await ctx.db.select({ room: onSince.room }).from(onSince).where(eq(onSince.type, 'Room'))
  ).length
  return n === 0 ? null : `Lights on in ${String(n)} ${n === 1 ? 'room' : 'rooms'}, as last seen.`
}
