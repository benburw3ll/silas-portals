// Amazon's own `line` view (#1037): what the console's rail says for it. Core's free line is the
// day's daily line, else "No data yet", so a portal holding orders read as empty on any day with no
// order and no delivery. This line says the day's line when the day has one (dailyLine itself
// stays the day's only, for the daily summary), else where the portal stands: what is arriving,
// then the cart, then when the last order was. Null with nothing held, which core shows as
// "No data yet". It reads the portal's own tables only and writes nothing; counts and days only,
// never a product name. Every tone is neutral: nothing here waits on the owner.
import { FREE_LINE_VIEW, type GlanceHook, type LineGlance, type PluginContext } from '@silas/sdk'
import { count, max } from 'drizzle-orm'
import { arrivingCount, arrivingOn } from './orders.ts'
import { basket, lines } from './schema.ts'
import { plural } from './shop.ts'

const DAY_MS = 86_400_000

/** How long ago, from whole owner's days: "today", "yesterday", "4 days ago", "3 weeks ago". */
export function daysAgo(days: number): string {
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 14) return `${String(days)} days ago`
  if (days < 60) return `${String(Math.floor(days / 7))} weeks ago`
  return `${String(Math.floor(days / 30))} months ago`
}

const said = (value: string): LineGlance => ({ value, state: '', tone: 'neutral' })

/**
 * Where Amazon stands on a day with nothing of its own: the orders arriving today, else those on
 * the way, else the cart, else the last order. Null while it holds none of them.
 */
export async function standingLine(ctx: PluginContext): Promise<LineGlance | null> {
  const today = ctx.dayOf()
  const due = await arrivingOn(ctx, today)
  if (due > 0) return said(`${plural(due, 'order', 'orders')} arriving today`)
  const coming = await arrivingCount(ctx)
  if (coming > 0) return said(`${plural(coming, 'order', 'orders')} on the way`)
  const [cart] = await ctx.db.select({ n: count() }).from(basket)
  const things = cart?.n ?? 0
  if (things > 0) return said(`Cart: ${plural(things, 'thing', 'things')}`)
  const [last] = await ctx.db.select({ at: max(lines.orderedAt) }).from(lines)
  const at = last?.at ?? null
  if (at === null) return null
  const days = Math.round((Date.parse(today) - Date.parse(ctx.dayOf(new Date(at)))) / DAY_MS)
  return said(`Last order ${daysAgo(days)}`)
}

/** The glance hook: the `line` view only, from the day's line first. */
export const amazonGlance =
  (dailyLine: (day: string, ctx: PluginContext) => Promise<string | null>): GlanceHook =>
  async (viewId, ctx) => {
    if (viewId !== FREE_LINE_VIEW) return null
    const day = await dailyLine(ctx.dayOf(), ctx)
    return day === null ? await standingLine(ctx) : said(day)
  }
