// Ring's own `line` view (#1272): what the console's rail says for it. Core's free line is the
// day's daily line, and Ring's says "No camera events." on a quiet day, so a portal holding weeks
// of events read as if it had none. This line is the day's line only when the day had events,
// else when the last event was ("Last motion yesterday", "Last doorbell ring 3 days ago"), else
// null, which core shows as "No data yet". It reads the portal's own table only and writes
// nothing; kinds and days only, never a camera's name. The tone is neutral: nothing here waits
// on the owner.
import type { LineGlance, PluginContext } from '@silas/sdk'
import { desc } from 'drizzle-orm'
import { eventsLine, eventsOn } from './daily.ts'
import { isPerson } from './format.ts'
import { events } from './schema.ts'

const DAY_MS = 86_400_000

/** How long ago, from whole owner's days: "today", "yesterday", "4 days ago", "3 weeks ago". */
export function daysAgo(days: number): string {
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 14) return `${String(days)} days ago`
  if (days < 60) return `${String(Math.floor(days / 7))} weeks ago`
  return `${String(Math.floor(days / 30))} months ago`
}

/** What an event was, as the line names it: "doorbell ring", "person seen", "motion"... */
export function eventNoun(kind: string, detection: string | null): string {
  if (kind === 'ding') return 'doorbell ring'
  if (kind === 'on_demand') return 'live view'
  return isPerson(detection) ? 'person seen' : 'motion'
}

const said = (value: string): LineGlance => ({ value, state: '', tone: 'neutral' })

/** The rail's line: the day's events, else the last event's day, else null (nothing held). */
export async function ringLine(ctx: PluginContext): Promise<LineGlance | null> {
  const today = ctx.dayOf()
  const n = await eventsOn(today, ctx)
  if (n > 0) return said(eventsLine(n))
  const [last] = await ctx.db
    .select({ kind: events.kind, detection: events.detection, at: events.at })
    .from(events)
    .orderBy(desc(events.at), desc(events.id))
    .limit(1)
  if (last === undefined) return null
  const days = Math.round((Date.parse(today) - Date.parse(ctx.dayOf(new Date(last.at)))) / DAY_MS)
  return said(`Last ${eventNoun(last.kind, last.detection)} ${daysAgo(days)}`)
}
