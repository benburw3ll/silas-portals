// What the portal keeps between looks: its settings and the last look (server/schema.ts).
import type { PluginContext } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import type { z } from 'zod'
import { Settings, Snapshot } from '../contract.ts'
import { ONE_ROW, settings as settingsTable, snapshot as snapshotTable } from './schema.ts'

/** The snapshot as stored: everything but the settings, which have their own row. */
export const View = Snapshot.omit({ settings: true })
export type View = z.infer<typeof View>

/** The last look and how the looks have gone. */
export interface Stored {
  view: View
  lookedAt: string | null
  failures: number
  refused: boolean
}

export const emptyView = (): View => ({
  account: null,
  repos: [],
  totals: { open: 0, failing: 0, merged: 0, runnersOnline: 0, runnersTotal: 0, runnersBusy: 0 },
  checkedAt: null,
  error: null,
  callsLeft: null,
  tokenKind: 'unknown',
  scopes: [],
})

export async function readSettings(ctx: PluginContext): Promise<Settings> {
  const [row] = await ctx.db.select().from(settingsTable).where(eq(settingsTable.id, ONE_ROW))
  if (row === undefined) return Settings.parse({ repos: [] })
  const parsed = Settings.safeParse({ repos: JSON.parse(row.repos) as unknown })
  return parsed.success ? parsed.data : Settings.parse({ repos: [] })
}

export async function saveSettings(ctx: PluginContext, next: Settings): Promise<void> {
  const now = ctx.now().toISOString()
  const repos = JSON.stringify(next.repos)
  await ctx.db
    .insert(settingsTable)
    .values({ id: ONE_ROW, repos, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: settingsTable.id, set: { repos, updatedAt: now } })
}

export async function readStored(ctx: PluginContext): Promise<Stored | null> {
  const [row] = await ctx.db.select().from(snapshotTable).where(eq(snapshotTable.id, ONE_ROW))
  if (row === undefined) return null
  const parsed = View.safeParse(JSON.parse(row.json))
  return {
    view: parsed.success ? parsed.data : emptyView(),
    lookedAt: row.lookedAt,
    failures: row.failures,
    refused: row.refused,
  }
}

/** The statement that stores a look's outcome, for a batch. */
export function storeLook(ctx: PluginContext, stored: Stored) {
  const now = ctx.now().toISOString()
  const row = {
    json: JSON.stringify(stored.view),
    lookedAt: stored.lookedAt,
    failures: stored.failures,
    refused: stored.refused,
    updatedAt: now,
  }
  return ctx.db
    .insert(snapshotTable)
    .values({ id: ONE_ROW, createdAt: now, ...row })
    .onConflictDoUpdate({ target: snapshotTable.id, set: row })
}
