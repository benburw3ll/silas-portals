// How alerts reach the owner (#209): a ceiling per hour across every alert, and how long a failed
// send may still be retried. One `settings` row (owner "alerts", key "delivery"; alert names
// always have a dot, so it can't clash with one), read on every use, so `cli alerts delivery` and
// PATCH /v1/alerts change a running core at once. Unset, there is no ceiling. Alerts go at any
// hour (ADR-0066): a row's `quietHours` from before is ignored and dropped on the next change.
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'

const ROW = { owner: 'alerts', key: 'delivery' } as const

export interface Delivery {
  /** The most alerts sent in any 60 minutes; the rest go in one summary. None by default. */
  perHour: number | null
  /** How long after it was raised a failed alert is retried. */
  expiryMinutes: number
}

export const DELIVERY_DEFAULTS: Delivery = { perHour: null, expiryMinutes: 30 }

export const PER_HOUR = { min: 1, max: 60 } as const
export const EXPIRY_MINUTES = { min: 1, max: 24 * 60 } as const

export const DeliveryPatch = z.strictObject({
  perHour: z.int().min(PER_HOUR.min).max(PER_HOUR.max).nullable().optional(),
  expiryMinutes: z.int().min(EXPIRY_MINUTES.min).max(EXPIRY_MINUTES.max).optional(),
})
export type DeliveryPatch = z.output<typeof DeliveryPatch>

/** Read leniently: a stored value that no longer fits falls back to its default. */
const Saved = z.object({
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
