// The AI caps as a per-home setting: one `settings` row (owner "ai", key "caps"), read on every
// reservation, so a change applies to the next call with no restart. Only the owner changes it,
// through admin HTTP (/v1/ai/caps, the hub's Usage page) or the command line (`cli ai caps set`);
// nothing a plugin, the assistant or a token without the admin scope holds can write it.
// Stored values are read leniently, field by field: one that doesn't fit is its default, or for
// the lifetime total, whose default is none, the tightest cap that fits; never "no cap". Changes
// are strict.
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'

export interface Caps {
  dailyUsd: number
  monthlyUsd: number
  /** What may be spent in all, ever; `null` is no cap (total spend is still counted). */
  totalUsd: number | null
  /** What any one caller may spend in a day. */
  callerDailyUsd: number
  /** A warning is logged when the day's or the month's spend passes this share of its cap. */
  warnPct: number
}

/** A fresh home's caps, as the owner approved them. Raising one needs the owner's explicit OK. */
export const DEFAULT_CAPS: Readonly<Caps> = Object.freeze({
  dailyUsd: 1,
  monthlyUsd: 15,
  totalUsd: null,
  callerDailyUsd: 0.5,
  warnPct: 80,
})

/** The most each cap may be set to: a typo guard, not a budget. */
export const CAP_LIMITS = Object.freeze({
  dailyUsd: 50,
  monthlyUsd: 500,
  totalUsd: 5000,
  callerDailyUsd: 50,
})

// z.number() refuses NaN and the infinities.
const usd = (max: number) => z.number().min(0).max(max)

const FIELDS = {
  dailyUsd: usd(CAP_LIMITS.dailyUsd),
  monthlyUsd: usd(CAP_LIMITS.monthlyUsd),
  totalUsd: usd(CAP_LIMITS.totalUsd).nullable(),
  callerDailyUsd: usd(CAP_LIMITS.callerDailyUsd),
  warnPct: z.number().int().min(1).max(100),
} as const

type Field = keyof typeof FIELDS
const FIELD_NAMES = Object.keys(FIELDS) as Field[]

/** A change to some of the caps, as admin HTTP and the command line take it. */
export const CapsPatch = z.strictObject({
  dailyUsd: FIELDS.dailyUsd.optional(),
  monthlyUsd: FIELDS.monthlyUsd.optional(),
  totalUsd: FIELDS.totalUsd.optional(),
  callerDailyUsd: FIELDS.callerDailyUsd.optional(),
  warnPct: FIELDS.warnPct.optional(),
})
export type CapsPatch = z.infer<typeof CapsPatch>

/** A change that doesn't fit: the message says why. */
export class CapsError extends Error {
  override name = 'CapsError'
}

/**
 * A stored lifetime total that doesn't fit (above CAP_LIMITS after a build lowered it, or not a
 * number): the default is no cap, so it reads as the tightest cap that fits instead. A number is
 * clamped into the range; anything else is the range's top.
 */
const fittedTotal = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v)
    ? Math.min(Math.max(v, 0), CAP_LIMITS.totalUsd)
    : CAP_LIMITS.totalUsd

/**
 * The caps a stored value means: each field that fits, the default for each that doesn't, and a
 * lifetime total that doesn't fit as a cap, never none (only a stored `null`, or no total, is no
 * lifetime cap). The daily cap never counts above the monthly one, so a bad row can only tighten
 * the caps.
 */
export function readCaps(saved: unknown): Caps {
  const caps: Caps = { ...DEFAULT_CAPS }
  if (typeof saved === 'object' && saved !== null && !Array.isArray(saved)) {
    const row = saved as Record<string, unknown>
    for (const field of FIELD_NAMES) {
      if (!Object.hasOwn(row, field)) continue
      const tried = FIELDS[field].safeParse(row[field])
      if (tried.success) (caps as unknown as Record<Field, number | null>)[field] = tried.data
      else if (field === 'totalUsd') caps.totalUsd = fittedTotal(row[field])
    }
  }
  caps.dailyUsd = Math.min(caps.dailyUsd, caps.monthlyUsd)
  return caps
}

/** Whether `after` lets more be spent than `before` in any way. */
export function raisesCaps(before: Caps, after: Caps): boolean {
  if (
    after.totalUsd === null
      ? before.totalUsd !== null
      : after.totalUsd > (before.totalUsd ?? Infinity)
  ) {
    return true
  }
  return (
    after.dailyUsd > before.dailyUsd ||
    after.monthlyUsd > before.monthlyUsd ||
    after.callerDailyUsd > before.callerDailyUsd
  )
}

const OWNER = 'ai'
const KEY = 'caps'

export class CapsStore {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  async get(): Promise<Caps> {
    const [row] = await this.#db.orm
      .select({ value: settings.value })
      .from(settings)
      .where(and(eq(settings.owner, OWNER), eq(settings.key, KEY)))
    return readCaps(row?.value)
  }

  /** Changes some caps; rejects with a CapsError if the result doesn't fit. */
  update(patch: unknown, at = new Date()): Promise<{ before: Caps; after: Caps }> {
    return Promise.resolve().then(() => this.#update(patch, at))
  }

  #update(patch: unknown, at: Date): { before: Caps; after: Caps } {
    const parsed = CapsPatch.safeParse(patch)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      const field = issue?.path.join('.') ?? ''
      throw new CapsError(
        field === ''
          ? `Not a change to the AI caps: ${issue?.message ?? 'invalid'}.`
          : `AI cap "${field}": ${issue?.message ?? 'invalid'}.`,
      )
    }
    const changes = parsed.data
    // Read, check and write in one transaction, so a change from the hub and one from the command
    // line at the same time can't undo each other or pass the daily-under-monthly check together.
    return this.#db.orm.transaction(
      (tx) => {
        const [row] = tx
          .select({ value: settings.value })
          .from(settings)
          .where(and(eq(settings.owner, OWNER), eq(settings.key, KEY)))
          .all()
        const before = readCaps(row?.value)
        const after: Caps = { ...before }
        for (const field of FIELD_NAMES) {
          const value = changes[field]
          if (value !== undefined) (after as unknown as Record<Field, number | null>)[field] = value
        }
        if (after.dailyUsd > after.monthlyUsd) {
          throw new CapsError(
            `The daily AI cap ($${String(after.dailyUsd)}) may not be above the monthly one ` +
              `($${String(after.monthlyUsd)}).`,
          )
        }
        const value = { ...after }
        const updatedAt = at.toISOString()
        tx.insert(settings)
          .values({ owner: OWNER, key: KEY, value, updatedAt })
          .onConflictDoUpdate({
            target: [settings.owner, settings.key],
            set: { value, updatedAt },
          })
          .run()
        return { before, after }
      },
      { behavior: 'immediate' },
    )
  }
}
