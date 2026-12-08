// The WHOOP portal's daily line (ADR-0025): the day's sleep, recovery and strain from its own
// table, as the console tile's rings show them (ADR-0048); it never asks WHOOP. The table keeps
// the latest snapshot only, so a day before it has no line rather than a later refresh's (#108),
// and a day after it says when WHOOP last synced. Only an `ok` snapshot is a sync (#1143): a
// `not_connected` one gives no line, since WHOOP's setup state already reaches Silas, and a
// failing fetch says it couldn't sync unless it kept the last good scores.
import { dayWords, type PluginContext } from '@silas/sdk'
import { desc } from 'drizzle-orm'
import { Snapshot } from '../contract.ts'
import { dataOf, scoresLine } from '../scores.ts'
import { snapshots } from './schema.ts'

export async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  const [last] = await ctx.db
    .select({ savedAt: snapshots.savedAt, json: snapshots.json })
    .from(snapshots)
    .orderBy(desc(snapshots.savedAt))
    .limit(1)
  if (last === undefined) return null
  const saved = ctx.dayOf(new Date(last.savedAt))
  if (saved > day) return null
  const snap = read(last.json)
  // A row that doesn't read proves no sync, so it says nothing.
  if (snap === null || snap.status === 'not_connected') return null
  // In words, never a day key (#1442): "yesterday" on today's line, else "on Mon, Dec 1".
  const today = day === ctx.dayOf() ? day : undefined
  const on = (d: string) => {
    const when = dayWords(d, today)
    return when === 'yesterday' ? when : `on ${when}`
  }
  if (snap.status === 'ok') {
    if (saved < day) return `WHOOP last synced ${on(saved)}.`
    return scoresLine(snap) ?? 'WHOOP synced, no scores yet.'
  }
  if (saved === day) {
    const scores = scoresLine(dataOf(snap))
    if (scores !== null) return scores
  }
  const failed =
    snap.status === 'reauth_needed' ? 'WHOOP needs signing in again' : "WHOOP couldn't sync"
  const synced = snap.last_good === undefined ? null : dayOf(snap.last_good.updated_at, ctx)
  return synced === null ? `${failed}.` : `${failed}; it last synced ${on(synced)}.`
}

function read(json: string): Snapshot | null {
  try {
    const parsed = Snapshot.safeParse(JSON.parse(json))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** The owner's day of a stored time, or null when it doesn't read. */
function dayOf(at: string, ctx: PluginContext): string | null {
  const time = new Date(at)
  return Number.isNaN(time.getTime()) ? null : ctx.dayOf(time)
}
