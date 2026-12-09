// Pairing a screen (#75, ADR-0019). On the hub an admin makes a one-time code for a named device
// (the hub's Settings → Devices, or `cli devices pair <name>`); the device trades it on the
// screens listener for its own token (POST /v1/pair).
// - A code is 8 characters of Crockford's base32 (no I, L, O or U): 40 random bits, shown as
//   ABCD-EFGH. Typed back, case, dashes and spaces don't matter, and O, I and L read as 0, 1, 1.
// - Only its SHA-256 hash is stored. It works for five minutes, once: the trade marks it used and
//   stores the device's token in one immediate transaction, so two racing requests can't both win,
//   and a failure leaves the code unused and no token.
// - Every trade counts against one global throttle, and every failed credential on the screens
//   listener against another: behind the private network's proxy every caller is 127.0.0.1. Two,
//   so a revoked screen's open tabs, still knocking, never keep the owner from pairing it again.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { and, eq, gt, isNull, lt, or } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { pairingCodes, tokens } from '../db/schema/core.ts'
import type { Scrubber } from '../secrets/scrubber.ts'
import { DEVICE_SCOPES, deviceMayHold } from './scopes.ts'
import type { CreatedToken, TokenRegistry } from './tokens.ts'

/** Crockford's base32: 32 symbols, none that reads as another. */
export const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
/** 8 symbols of 5 bits: 40 bits. */
export const CODE_LENGTH = 8
export const CODE_TTL_MS = 5 * 60_000
/** Used and expired codes are deleted a day on. */
const KEEP_MS = 86_400_000

export class PairingError extends Error {
  override name = 'PairingError'
}

const hashOf = (code: string): Buffer => createHash('sha256').update(code, 'utf8').digest()

/** A fresh code, without its dash. Each byte's low 5 bits: 256 is a multiple of 32, so even. */
export function newCode(): string {
  return [...randomBytes(CODE_LENGTH)].map((b) => CODE_ALPHABET[b & 31]).join('')
}

/** ABCD-EFGH, as the hub and the command line show it. */
export const formatCode = (code: string): string => `${code.slice(0, 4)}-${code.slice(4)}`

/** What a stored code is: CODE_LENGTH symbols of CODE_ALPHABET. */
const CODE_PATTERN = new RegExp(`^[${CODE_ALPHABET}]{${String(CODE_LENGTH)}}$`)

/** A typed code as stored, or null when it can't be one. */
export function normalizeCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  return CODE_PATTERN.test(code) ? code : null
}

/** A device's name: 1 to 64 characters, one line. */
export function deviceName(input: string): string {
  const name = input.trim()
  let control = false
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i)
    if (c < 32 || c === 127) control = true
  }
  if (name === '' || name.length > 64 || control) {
    throw new PairingError('A device name is 1 to 64 characters on one line.')
  }
  return name
}

export interface NewCode {
  /** As shown: ABCD-EFGH. */
  code: string
  name: string
  scopes: string[]
  expiresAt: string
}

export class PairingCodes {
  readonly #db: Db
  readonly #now: () => Date
  readonly #scrubber: Scrubber | null

  constructor(db: Db, opts: { now?: () => Date; scrubber?: Scrubber } = {}) {
    this.#db = db
    this.#now = opts.now ?? (() => new Date())
    this.#scrubber = opts.scrubber ?? null
  }

  /** A one-time code for a device called `name`, with `scopes` (every portal and the layout). */
  async create(name: string, scopes: readonly string[] = DEVICE_SCOPES): Promise<NewCode> {
    const device = deviceName(name)
    const refused = scopes.filter((s) => !deviceMayHold(s))
    if (scopes.length === 0 || refused.length > 0) {
      throw new PairingError(
        `A device may hold portals and the layout only${refused.length > 0 ? `, not ${refused.join(', ')}` : ''}.`,
      )
    }
    const now = this.#now()
    const code = newCode()
    const expiresAt = new Date(now.getTime() + CODE_TTL_MS).toISOString()
    const old = new Date(now.getTime() - KEEP_MS).toISOString()
    await this.#db.orm
      .delete(pairingCodes)
      .where(or(lt(pairingCodes.expiresAt, old), lt(pairingCodes.usedAt, old)))
    await this.#db.orm.insert(pairingCodes).values({
      hash: hashOf(code).toString('hex'),
      deviceName: device,
      scopes: [...scopes],
      createdAt: now.toISOString(),
      expiresAt,
    })
    // Core's log never shows it, whichever way it is written.
    this.#scrubber?.add(code)
    this.#scrubber?.add(formatCode(code))
    return { code: formatCode(code), name: device, scopes: [...scopes], expiresAt }
  }

  /**
   * Trades a code for a device token: null for a code that is wrong, used or expired. The code is
   * compared in constant time with every live one (a handful at most), then used up and the token
   * stored in one immediate transaction: synchronous, so two requests can never interleave in it.
   */
  redeem(input: string, registry: TokenRegistry): CreatedToken | null {
    const code = normalizeCode(input)
    if (code === null) return null
    const wanted = hashOf(code)
    const now = this.#now().toISOString()
    const device = this.#db.orm.transaction(
      (tx) => {
        const live = tx
          .select()
          .from(pairingCodes)
          .where(and(isNull(pairingCodes.usedAt), gt(pairingCodes.expiresAt, now)))
          .all()
        let match: (typeof live)[number] | undefined
        for (const row of live) {
          const stored = Buffer.from(row.hash, 'hex')
          if (stored.length === wanted.length && timingSafeEqual(stored, wanted)) match = row
        }
        if (match === undefined) return null
        const used = tx
          .update(pairingCodes)
          .set({ usedAt: now })
          .where(and(eq(pairingCodes.hash, match.hash), isNull(pairingCodes.usedAt)))
          .run()
        if (used.changes !== 1) return null
        const made = registry.newDevice(match.deviceName, match.scopes)
        tx.insert(tokens).values(made.row).run()
        return made
      },
      { behavior: 'immediate' },
    )
    return device === null ? null : registry.adopt(device)
  }
}

/** At most `max` hits in any `windowMs`; a refused hit isn't counted, so it recovers. */
export class Throttle {
  readonly #max: number
  readonly #windowMs: number
  readonly #now: () => Date
  #hits: number[] = []

  constructor(opts: { max: number; windowMs: number; now?: () => Date }) {
    this.#max = opts.max
    this.#windowMs = opts.windowMs
    this.#now = opts.now ?? (() => new Date())
  }

  /** Counts one hit; false when the window is already full. */
  hit(): boolean {
    const now = this.#now().getTime()
    this.#hits = this.#hits.filter((t) => now - t < this.#windowMs)
    if (this.#hits.length >= this.#max) return false
    this.#hits.push(now)
    return true
  }
}

/** The screens listener's two throttles, each for every caller together. */
export interface ScreensThrottles {
  /** Ten pairing tries a minute. */
  pair: Throttle
  /** Thirty failed credentials a minute (requests and event sockets). */
  credentials: Throttle
}

export function screensThrottle(now?: () => Date): ScreensThrottles {
  const clock = now === undefined ? {} : { now }
  return {
    pair: new Throttle({ max: 10, windowMs: 60_000, ...clock }),
    credentials: new Throttle({ max: 30, windowMs: 60_000, ...clock }),
  }
}
