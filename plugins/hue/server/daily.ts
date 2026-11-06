// The lights portal's daily line (ADR-0025): how many rooms were last seen on, from its own
// table; it never asks the bridge. The table holds only now, so a past day has no line: the
// daily summary would otherwise store today's rooms under it (#108).
import type { PluginContext } from '@silas/sdk'
import { onSince } from './schema.ts'

export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  if (day !== ctx.dayOf()) return null
  const n = (await ctx.db.select({ room: onSince.room }).from(onSince)).length
  return n === 0 ? null : `Lights on in ${String(n)} ${n === 1 ? 'room' : 'rooms'}, as last seen.`
}
