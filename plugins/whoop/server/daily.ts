// The WHOOP portal's daily line (ADR-0025): the day's sleep, recovery and strain from its own
// table, as the console tile's rings show them (ADR-0048); it never asks WHOOP. The table keeps
// the latest snapshot only, so a day before it has no line rather than a later refresh's (#108),
// and a day after it says when WHOOP last synced.
import type { PluginContext } from '@silas/sdk'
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
  if (saved < day) return `WHOOP last synced on ${saved}.`
  let raw: unknown = null
  try {
    raw = JSON.parse(last.json)
  } catch {
    // A row that doesn't read says only that WHOOP synced.
  }
  const parsed = Snapshot.safeParse(raw)
  return scoresLine(dataOf(parsed.success ? parsed.data : null)) ?? 'WHOOP synced, no scores yet.'
}
