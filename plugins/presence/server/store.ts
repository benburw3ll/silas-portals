// What every part of Presence reads and writes the same way: the one settings row (ADR-0020),
// with the pause that every write and publish reads again first (ADR-0036 decision 1), the home
// state, and how long each kind of row is kept.
import type { PluginContext } from '@silas/sdk'
import { desc } from 'drizzle-orm'
import { DEFAULT_AWAY_AFTER_MINUTES } from '../contract.ts'
import { changes, settings, SETTINGS_ROW } from './schema.ts'

export const MINUTE_MS = 60_000
/** Raw readings: a day at most (ADR-0036 decision 3). Reads ignore older ones whatever the prune did. */
export const RAW_KEEP_MS = 24 * 60 * MINUTE_MS
/** Derived rows: 400 days. */
export const DERIVED_KEEP_MS = 400 * 24 * 60 * MINUTE_MS

export const iso = (ms: number) => new Date(ms).toISOString()

export interface Settings {
  awayAfterMinutes: number
  paused: boolean
  /** Apple refused the session: the owner signs in again. */
  applePhoneReauth: boolean
  /** Since when the Apple sign-in's session has held (ADR-0086 decision 6); null while none is. */
  appleSince: string | null
  /** When Apple ended the last session; null unless it wants a new sign-in. */
  appleEndedAt: string | null
}

const DEFAULTS: Readonly<Settings> = {
  awayAfterMinutes: DEFAULT_AWAY_AFTER_MINUTES,
  paused: false,
  applePhoneReauth: false,
  appleSince: null,
  appleEndedAt: null,
}

/** The settings row, or the defaults before the owner changed one. */
export async function readSettings(ctx: PluginContext): Promise<Settings> {
  const [row] = await ctx.db
    .select({
      awayAfterMinutes: settings.awayAfterMinutes,
      paused: settings.paused,
      applePhoneReauth: settings.applePhoneReauth,
      appleSince: settings.appleSince,
      appleEndedAt: settings.appleEndedAt,
    })
    .from(settings)
  return row ?? { ...DEFAULTS }
}

/** Writes only the settings it is given; the row starts from the defaults. */
export async function saveSettings(ctx: PluginContext, patch: Partial<Settings>): Promise<void> {
  const at = ctx.now().toISOString()
  const values = { ...(await readSettings(ctx)), ...patch }
  await ctx.db
    .insert(settings)
    .values({ id: SETTINGS_ROW, ...values, createdAt: at, updatedAt: at })
    .onConflictDoUpdate({ target: settings.id, set: { ...patch, updatedAt: at } })
}

/** Read again before each write and publish: a paused portal keeps and sends nothing new. */
export const isPaused = async (ctx: PluginContext): Promise<boolean> =>
  (await readSettings(ctx)).paused

/** Home or away from the last arrival or departure; away with no `since` before the first. */
export async function currentState(
  ctx: PluginContext,
): Promise<{ home: boolean; since: string | null }> {
  const [last] = await ctx.db
    .select({ kind: changes.kind, at: changes.at })
    .from(changes)
    // A departure dated at the last sighting can share its arrival's `at`: the later write wins.
    .orderBy(desc(changes.at), desc(changes.createdAt), desc(changes.id))
    .limit(1)
  return last === undefined
    ? { home: false, since: null }
    : { home: last.kind === 'arrived', since: last.at }
}
