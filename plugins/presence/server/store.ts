// What every part of Presence reads and writes the same way: the one settings row (ADR-0020),
// with the pause that every write and publish reads again first (ADR-0036 decision 1).
import type { PluginContext } from '@silas/sdk'
import {
  DEFAULT_AWAY_AFTER_MINUTES,
  DEFAULT_FIND_MY_MINUTES,
  DEFAULT_ITEMS_MINUTES,
} from '../contract.ts'
import { settings, SETTINGS_ROW } from './schema.ts'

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
