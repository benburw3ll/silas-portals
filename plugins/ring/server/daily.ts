// The cameras portal's daily line (ADR-0025): how many events the day had, from its own table;
// it never asks Ring. A day with none says so only when Ring was read on it or after: a home not
// signed in, or a day Ring was down, has no line rather than a zero it never measured.
import type { PluginContext } from '@silas/sdk'
import { and, gte, lt } from 'drizzle-orm'
import { events, state } from './schema.ts'

const DAY_MS = 86_400_000

/** How many events the owner's day `day` had. */
export async function eventsOn(day: string, ctx: PluginContext): Promise<number> {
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
  return rows.filter((r) => ctx.dayOf(new Date(r.at)) === day).length
}

/** The line of a day Ring was read with no event: `/day` counts it as nothing (#1452). */
export const NO_EVENTS_LINE = 'No camera events.'

/** "No camera events.", "1 camera event.", "3 camera events." */
export const eventsLine = (n: number): string =>
  n === 0 ? NO_EVENTS_LINE : `${String(n)} camera ${n === 1 ? 'event' : 'events'}.`

export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  const n = await eventsOn(day, ctx)
  if (n === 0) {
    const [read] = await ctx.db.select({ at: state.readAt }).from(state).limit(1)
    const at = read?.at ?? null
    if (at === null || ctx.dayOf(new Date(at)) < day) return null
  }
  return eventsLine(n)
}
