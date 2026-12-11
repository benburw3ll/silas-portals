// Deals's own `line` view (#1272): what the console's rail says for it. Core's free line is the
// day's daily line, else "No data yet", so a portal holding hunts and items read as empty on any day
// no hunt finished. This line says the day's line when the day has one (dailyLine itself stays the
// day's only, for the daily summary), else where the portal stands: the hunts on their way, then
// those waiting for the AI budget, then when the last hunt ended, then the items watched or known.
// Null with none of them, which core shows as "No data yet". It reads the portal's own tables and
// writes nothing; counts and days only, never what was hunted. No tone asks for the owner: a hunt
// waiting for the budget runs by itself when there is room.
import { FREE_LINE_VIEW, type GlanceHook, type LineGlance, type PluginContext } from '@silas/sdk'
import { count, eq, inArray, max } from 'drizzle-orm'
import { hunts } from './schema.ts'
import { itemCounts } from './staples.ts'

const DAY_MS = 86_400_000

/** How long ago, from whole owner's days: "today", "yesterday", "4 days ago", "3 weeks ago". */
export function daysAgo(days: number): string {
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 14) return `${String(days)} days ago`
  if (days < 60) return `${String(Math.floor(days / 7))} weeks ago`
  return `${String(Math.floor(days / 30))} months ago`
}

const plural = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`

async function huntsIn(statuses: string[], ctx: PluginContext): Promise<number> {
  const [row] = await ctx.db
    .select({ n: count() })
    .from(hunts)
    .where(inArray(hunts.status, statuses))
  return row?.n ?? 0
}

/**
 * Where Deals stands on a day with nothing of its own: the hunts on their way, else those waiting
 * for the budget, else the last hunt's day (with how many are watched), else the items watched or
 * known. Null while it holds none of them.
 */
export async function standingLine(ctx: PluginContext): Promise<LineGlance | null> {
  const hunting = await huntsIn(['queued', 'running'], ctx)
  if (hunting > 0) {
    return {
      value: `${plural(hunting, 'hunt', 'hunts')} on the way`,
      state: 'Hunting',
      tone: 'info',
    }
  }
  const waiting = await huntsIn(['waiting'], ctx)
  if (waiting > 0) {
    const value = `${plural(waiting, 'hunt', 'hunts')} waiting`
    return { value, state: 'Waiting for budget', tone: 'neutral' }
  }
  const known = await itemCounts(ctx)
  const watched = known.watching > 0 ? `${String(known.watching)} watched` : ''
  // The last hunt that found its answer: a failed or cancelled one also stamps finishedAt.
  const [last] = await ctx.db
    .select({ at: max(hunts.finishedAt) })
    .from(hunts)
    .where(eq(hunts.status, 'done'))
  const at = last?.at ?? null
  if (at !== null) {
    const days = Math.round(
      (Date.parse(ctx.dayOf()) - Date.parse(ctx.dayOf(new Date(at)))) / DAY_MS,
    )
    return { value: `Last hunt ${daysAgo(days)}`, state: watched, tone: 'neutral' }
  }
  if (watched !== '') return { value: watched, state: '', tone: 'neutral' }
  if (known.items > 0) {
    return { value: `${plural(known.items, 'thing', 'things')} known`, state: '', tone: 'neutral' }
  }
  return null
}

/** The glance hook: the `line` view only, from the day's line first. */
export const dealsGlance =
  (dailyLine: (day: string, ctx: PluginContext) => Promise<string | null>): GlanceHook =>
  async (viewId, ctx) => {
    if (viewId !== FREE_LINE_VIEW) return null
    const day = await dailyLine(ctx.dayOf(), ctx)
    return day === null ? await standingLine(ctx) : { value: day, state: '', tone: 'neutral' }
  }
