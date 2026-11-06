// The lights portal's daily line (ADR-0025): how many rooms were last seen on, from its own
// table; it never asks the bridge.
import type { PluginContext } from '@silas/sdk'
import { onSince } from './schema.ts'

export async function dailyLine(_day: string, ctx: PluginContext): Promise<string | null> {
  const n = (await ctx.db.select({ room: onSince.room }).from(onSince)).length
  return n === 0 ? null : `Lights on in ${String(n)} ${n === 1 ? 'room' : 'rooms'}, as last seen.`
}
