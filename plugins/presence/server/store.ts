// What every part of Presence reads and writes the same way: the one settings row (ADR-0020),
// with the pause that every write and publish reads again first (ADR-0036 decision 1), the home
// state and the place the owner is at, the named places, and how long each kind of row is kept.
import type { PluginContext } from '@silas/sdk'
import { asc, desc, inArray } from 'drizzle-orm'
import {
  DEFAULT_AWAY_AFTER_MINUTES,
  DEFAULT_FIND_MY_MINUTES,
  DEFAULT_ITEMS_MINUTES,
  type Place,
} from '../contract.ts'
import { changes, HOME_KINDS, places, settings, SETTINGS_ROW } from './schema.ts'

export const MINUTE_MS = 60_000
/** Raw readings: a day at most (ADR-0036 decision 3). Reads ignore older ones whatever the prune did. */
export const RAW_KEEP_MS = 24 * 60 * MINUTE_MS
/** How much older the fix before a live update may be and still agree with it (#509). */
export const LIVE_AGREE_MS = 30 * MINUTE_MS
/** Derived rows: 400 days. */
export const DERIVED_KEEP_MS = 400 * 24 * 60 * MINUTE_MS

export const iso = (ms: number) => new Date(ms).toISOString()

export interface Settings {
  awayAfterMinutes: number
  paused: boolean
  /** Find My (ADR-0084): the minutes between pulls of the phone and asks for the items. */
  findMyMinutes: number
  itemsMinutes: number
  /** Apple's id of the device that is the phone; null until the owner picks one. */
  phoneDeviceId: string | null
  /** When Find Devices and the network were last asked: kept, so a restart never asks early. */
  phonePulledAt: string | null
  itemsAskedAt: string | null
  /** Apple refused that account's session: the owner signs in again. */
  applePhoneReauth: boolean
  appleItemsReauth: boolean
}

const DEFAULTS: Readonly<Settings> = {
  awayAfterMinutes: DEFAULT_AWAY_AFTER_MINUTES,
  paused: false,
  findMyMinutes: DEFAULT_FIND_MY_MINUTES,
  itemsMinutes: DEFAULT_ITEMS_MINUTES,
  phoneDeviceId: null,
  phonePulledAt: null,
  itemsAskedAt: null,
  applePhoneReauth: false,
  appleItemsReauth: false,
}

/** The settings row, or the defaults before the owner changed one. */
export async function readSettings(ctx: PluginContext): Promise<Settings> {
  const [row] = await ctx.db
    .select({
      awayAfterMinutes: settings.awayAfterMinutes,
      paused: settings.paused,
      findMyMinutes: settings.findMyMinutes,
      itemsMinutes: settings.itemsMinutes,
      phoneDeviceId: settings.phoneDeviceId,
      phonePulledAt: settings.phonePulledAt,
      itemsAskedAt: settings.itemsAskedAt,
      applePhoneReauth: settings.applePhoneReauth,
      appleItemsReauth: settings.appleItemsReauth,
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
    .where(inArray(changes.kind, [...HOME_KINDS]))
    // A departure dated at the last sighting can share its arrival's `at`: the later write wins.
    .orderBy(desc(changes.at), desc(changes.createdAt), desc(changes.id))
    .limit(1)
  return last === undefined
    ? { home: false, since: null }
    : { home: last.kind === 'arrived', since: last.at }
}

/** The owner's newest arrival at or departure from a named place; null before the first. */
export async function lastPlaceChange(
  ctx: PluginContext,
): Promise<{ kind: 'atPlace' | 'leftPlace'; placeId: string; at: string } | null> {
  const [last] = await ctx.db
    .select({ kind: changes.kind, placeId: changes.placeId, at: changes.at })
    .from(changes)
    .where(inArray(changes.kind, ['atPlace', 'leftPlace']))
    .orderBy(desc(changes.at), desc(changes.createdAt), desc(changes.id))
    .limit(1)
  if (last === undefined || last.placeId === null) return null
  return {
    kind: last.kind === 'atPlace' ? 'atPlace' : 'leftPlace',
    placeId: last.placeId,
    at: last.at,
  }
}

/** The named place the owner is at, from the last place change; null when none. */
export async function currentPlace(ctx: PluginContext): Promise<string | null> {
  const last = await lastPlaceChange(ctx)
  return last?.kind === 'atPlace' ? last.placeId : null
}

export const placeList = async (ctx: PluginContext): Promise<{ places: Place[] }> => ({
  places: await ctx.db
    .select({
      id: places.id,
      label: places.label,
      lat: places.lat,
      lon: places.lon,
      radiusM: places.radiusM,
      home: places.home,
    })
    .from(places)
    .orderBy(asc(places.label), asc(places.id)),
})

/** Whether the owner named at least one place. */
export const hasPlace = async (ctx: PluginContext): Promise<boolean> =>
  (await ctx.db.select({ id: places.id }).from(places).limit(1)).length > 0
