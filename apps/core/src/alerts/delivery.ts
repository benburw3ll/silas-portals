// How alerts reach the owner (#209): quiet hours, a ceiling per hour across every alert, and how
// long a failed send may still be retried. One `settings` row (owner "alerts", key "delivery";
// alert names always have a dot, so it can't clash with one), read on every use, so `cli alerts
// delivery` and PATCH /v1/alerts change a running core at once. Unset, alerts go as they always
// did: no quiet hours and no ceiling. What each alert does in quiet hours is its own setting
// (`quiet` in settings.ts). Nudges (#145) ask `quietNow` for the same quiet hours.
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'

const ROW = { owner: 'alerts', key: 'delivery' } as const

/** What an alert raised in quiet hours does: goes anyway, waits until they end, or is dropped. */
export const QUIET_MODES = ['send', 'hold', 'drop'] as const
export type QuietMode = (typeof QUIET_MODES)[number]
export const DEFAULT_QUIET_MODE: QuietMode = 'hold'

/** "HH:MM" to "HH:MM" in the owner's time zone; the end may be on the next day. */
export interface QuietHours {
  start: string
  end: string
}

export interface Delivery {
  /** None by default: alerts go at any hour. */
  quietHours: QuietHours | null
  /** The most alerts sent in any 60 minutes; the rest go in one summary. None by default. */
  perHour: number | null
  /** How long after it was raised (or released after quiet hours) a failed alert is retried. */
  expiryMinutes: number
}

export const DELIVERY_DEFAULTS: Delivery = { quietHours: null, perHour: null, expiryMinutes: 30 }

export const PER_HOUR = { min: 1, max: 60 } as const
export const EXPIRY_MINUTES = { min: 1, max: 24 * 60 } as const

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/

const QuietHoursSchema = z
  .strictObject({
    start: z.string().regex(HHMM, 'a time is HH:MM, from 00:00 to 23:59'),
    end: z.string().regex(HHMM, 'a time is HH:MM, from 00:00 to 23:59'),
  })
  .refine((q) => q.start !== q.end, 'quiet hours must start and end at different times')

export const DeliveryPatch = z.strictObject({
  quietHours: QuietHoursSchema.nullable().optional(),
  perHour: z.int().min(PER_HOUR.min).max(PER_HOUR.max).nullable().optional(),
  expiryMinutes: z.int().min(EXPIRY_MINUTES.min).max(EXPIRY_MINUTES.max).optional(),
})
export type DeliveryPatch = z.output<typeof DeliveryPatch>

/** Read leniently: a stored value that no longer fits falls back to its default. */
const Saved = z.object({
  quietHours: QuietHoursSchema.nullable().optional().catch(undefined),
  perHour: DeliveryPatch.shape.perHour.catch(undefined),
  expiryMinutes: DeliveryPatch.shape.expiryMinutes.catch(undefined),
})

/** A change that doesn't fit: the message names the setting. */
export class DeliveryError extends Error {
  override name = 'DeliveryError'
}

export class AlertDelivery {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  async get(): Promise<Delivery> {
    const [row] = await this.#db.orm
      .select({ value: settings.value })
      .from(settings)
      .where(and(eq(settings.owner, ROW.owner), eq(settings.key, ROW.key)))
    const saved = Saved.safeParse(row?.value ?? {})
    const v = saved.success ? saved.data : {}
    return {
      quietHours: v.quietHours ?? DELIVERY_DEFAULTS.quietHours,
      perHour: v.perHour ?? DELIVERY_DEFAULTS.perHour,
      expiryMinutes: v.expiryMinutes ?? DELIVERY_DEFAULTS.expiryMinutes,
    }
  }

  async update(patch: unknown, at = new Date()): Promise<Delivery> {
    const parsed = DeliveryPatch.safeParse(patch)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      const field = issue?.path.join('.') ?? ''
      throw new DeliveryError(
        `${field === '' ? 'Alert delivery' : `"${field}"`}: ${issue?.message ?? 'invalid'}.`,
      )
    }
    const value: Delivery = { ...(await this.get()) }
    const p = parsed.data
    if (p.quietHours !== undefined) value.quietHours = p.quietHours
    if (p.perHour !== undefined) value.perHour = p.perHour
    if (p.expiryMinutes !== undefined) value.expiryMinutes = p.expiryMinutes
    const updatedAt = at.toISOString()
    await this.#db.orm
      .insert(settings)
      .values({ ...ROW, value, updatedAt })
      .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
    return value
  }
}

const clocks = new Map<string, Intl.DateTimeFormat>()

/** Minutes since midnight of `at` in `timeZone`. */
function minuteOfDay(at: Date, timeZone: string): number {
  let format = clocks.get(timeZone)
  if (format === undefined) {
    format = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
    clocks.set(timeZone, format)
  }
  const parts = format.formatToParts(at)
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  return part('hour') * 60 + part('minute')
}

const minutes = (hhmm: string): number => {
  const [h = 0, m = 0] = hhmm.split(':').map(Number)
  return h * 60 + m
}

/**
 * Whether `at` falls in the quiet hours, read in `timeZone` (the owner's). They start at `start`
 * and end at `end`, which may be on the next day ("22:00" to "07:00"). None: never quiet.
 */
export function inQuietHours(quiet: QuietHours | null, at: Date, timeZone: string): boolean {
  if (quiet === null) return false
  const now = minuteOfDay(at, timeZone)
  const start = minutes(quiet.start)
  const end = minutes(quiet.end)
  return start < end ? now >= start && now < end : now >= start || now < end
}

/** Whether it's quiet hours now in this home: the one place nudges (#145) and alerts ask. */
export async function quietNow(db: Db, timeZone: string, at = new Date()): Promise<boolean> {
  return inQuietHours((await new AlertDelivery(db).get()).quietHours, at, timeZone)
}

/** "22:00-07:00" as quiet hours, "none" as none (null), and undefined when it's neither. */
export function parseQuietHours(arg: string): QuietHours | null | undefined {
  if (arg === 'none' || arg === 'off') return null
  const m = /^(\d{2}:\d{2})[-–](\d{2}:\d{2})$/.exec(arg)
  if (m === null) return undefined
  return { start: m[1] ?? '', end: m[2] ?? '' }
}
