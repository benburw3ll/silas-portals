// The cameras portal's daily line (ADR-0025): how many events the day had, from its own table;
// it never asks Ring.
import type { PluginContext } from '@silas/sdk'
import { and, gte, lt } from 'drizzle-orm'
import { events } from './schema.ts'

const DAY_MS = 86_400_000

export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  // A day in any time zone falls inside the UTC days around it; dayOf() picks the owner's.
  const start = Date.parse(`${day}T00:00:00.000Z`)
  const rows = await ctx.db
    .select({ at: events.at })
    .from(events)
    .where(
      and(
        gte(events.at, new Date(start - DAY_MS).toISOString()),
        lt(events.at, new Date(start + 2 * DAY_MS).toISOString()),
      ),
    )
  const n = rows.filter((r) => ctx.dayOf(new Date(r.at)) === day).length
  return n === 0 ? 'No camera events.' : `${String(n)} camera ${n === 1 ? 'event' : 'events'}.`
}
