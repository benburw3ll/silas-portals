// Photos's own `line` view (#1272): what the console's rail says for it. Core's free line is the
// day's daily line, else "No data yet", so a portal holding photos read as empty on any day none
// came. This line says the day's line when the day has one (dailyLine itself stays the day's only,
// for the daily summary), else how many photos are kept and the day the newest came. Null with
// none kept, which core shows as "No data yet". It reads the portal's own table and writes
// nothing; a count and a day only, never a caption.
import { FREE_LINE_VIEW, type GlanceHook, type LineGlance, type PluginContext } from '@silas/sdk'
import { count, max } from 'drizzle-orm'
import { items } from './schema.ts'

const DAY_MS = 86_400_000

/** How long ago, from whole owner's days: "today", "yesterday", "4 days ago", "3 weeks ago". */
export function daysAgo(days: number): string {
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 14) return `${String(days)} days ago`
  if (days < 60) return `${String(Math.floor(days / 7))} weeks ago`
  return `${String(Math.floor(days / 30))} months ago`
}

/** Where Photos stands on a day with none of its own: the count kept, and when the newest came. */
export async function standingLine(ctx: PluginContext): Promise<LineGlance | null> {
  const [row] = await ctx.db.select({ n: count(), day: max(items.day) }).from(items)
  const n = row?.n ?? 0
  const newest = row?.day ?? null
  if (n === 0 || newest === null) return null
  const days = Math.round((Date.parse(ctx.dayOf()) - Date.parse(newest)) / DAY_MS)
  return {
    value: `${String(n)} ${n === 1 ? 'photo' : 'photos'}`,
    state: `Newest ${daysAgo(days)}`,
    tone: 'neutral',
  }
}

/** The glance hook: the `line` view only, from the day's line first. */
export const photosGlance =
  (dailyLine: (day: string, ctx: PluginContext) => Promise<string | null>): GlanceHook =>
  async (viewId, ctx) => {
    if (viewId !== FREE_LINE_VIEW) return null
    const day = await dailyLine(ctx.dayOf(), ctx)
    return day === null ? await standingLine(ctx) : { value: day, state: '', tone: 'neutral' }
  }
