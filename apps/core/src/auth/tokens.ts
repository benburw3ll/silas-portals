// API tokens (ADR-0005). The registry only ever holds SHA-256 hashes, looked up in a Map, so a
// "token" like "constructor" or "__proto__" can never match an inherited property.
// Three kinds (#75): `api`, made by an admin (and the shell's in-memory ones); `device`, a paired
// screen's, which ends 90 days after its last use or after 30 days unused; `child`, one a device minted
// (a window of the Mac app, #76), which ends with its device. Revoking a device revokes its
// children, and whoever listens (the event sockets) hears it at once.
import { createHash, randomBytes } from 'node:crypto'
import { eq, inArray, or } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { tokens } from '../db/schema/core.ts'
import type { Scrubber } from '../secrets/scrubber.ts'

/** Recognisable prefix, so a leaked token is easy to spot (the pre-commit hook looks for it). */
export const TOKEN_PREFIX = 'wb_'
const MIN_TOKEN_LENGTH = 32

export type TokenKind = 'api' | 'device' | 'child'

/** How far ahead a device token's end is set: at pairing, and again with each use (ADR-0100). */
export const DEVICE_LIFETIME_MS = 90 * 86_400_000
/** A device unused this long stops working; each use renews it. */
export const DEVICE_IDLE_MS = 30 * 86_400_000
/** How often a use is written down: the last-used time is coarse, never a write per request. */
export const TOUCH_EVERY_MS = 3_600_000
/** The most children one device may hold: one per window, with room to spare. */
export const MAX_CHILDREN = 50

export interface TokenInfo {
  id: string
  name: string
  scopes: readonly string[]
  /** Ephemeral tokens (the shell's bootstrap token) live in memory only. */
  ephemeral: boolean
  createdAt: string
  kind: TokenKind
  /** A child's device; null for the other kinds. */
  parentId: string | null
  /** A device's end; null for the other kinds. */
  expiresAt: string | null
  /** A device's or child's last use, to the hour; null for the other kinds. */
  lastUsedAt: string | null
}

export interface CreatedToken extends TokenInfo {
  /** The secret token; returned once and never stored. */
  token: string
}

/** A device's state: working, past its 90 days, or unused for 30. */
export type DeviceState = 'active' | 'expired' | 'idle'

export interface DeviceInfo {
  id: string
  name: string
  scopes: readonly string[]
  pairedAt: string
  lastUsedAt: string | null
  expiresAt: string | null
  state: DeviceState
  /** How many child tokens it holds. */
  children: number
}

export class TokenError extends Error {
  override name = 'TokenError'
}

const hashOf = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex')
const newId = (): string => `tok_${randomBytes(6).toString('hex')}`
const newToken = (): string => TOKEN_PREFIX + randomBytes(32).toString('base64url')

type Row = typeof tokens.$inferSelect

const infoOf = (row: Row): TokenInfo => ({
  id: row.id,
  name: row.name,
  scopes: row.scopes,
  ephemeral: false,
  createdAt: row.createdAt,
  kind: row.kind,
  parentId: row.parentId,
  expiresAt: row.expiresAt,
  lastUsedAt: row.lastUsedAt,
})

/** A device's new token, its row and what the registry keeps, before anything is stored. */
export interface NewDevice {
  token: string
  hash: string
  info: TokenInfo
  row: typeof tokens.$inferInsert
}

export class TokenRegistry {
  readonly #db: Db
  readonly #scrubber: Scrubber
  readonly #now: () => Date
  readonly #byHash = new Map<string, TokenInfo>()
  readonly #hashById = new Map<string, string>()
  readonly #revoked = new Set<(ids: readonly string[]) => void>()
  /** Devices already reported as ended, so each is reported once. */
  readonly #ended = new Set<string>()

  private constructor(db: Db, scrubber: Scrubber, now: () => Date) {
    this.#db = db
    this.#scrubber = scrubber
    this.#now = now
  }

  static async open(
    db: Db,
    scrubber: Scrubber,
    now: () => Date = () => new Date(),
  ): Promise<TokenRegistry> {
    const registry = new TokenRegistry(db, scrubber, now)
    for (const row of await db.orm.select().from(tokens)) registry.#put(row.hash, infoOf(row))
    return registry
  }

  #put(hash: string, info: TokenInfo): void {
    this.#byHash.set(hash, info)
    this.#hashById.set(info.id, hash)
  }

  #drop(id: string): void {
    const hash = this.#hashById.get(id)
    if (hash !== undefined) this.#byHash.delete(hash)
    this.#hashById.delete(id)
  }

  /** The token with this id, or null. */
  byId(id: string): TokenInfo | null {
    const hash = this.#hashById.get(id)
    return hash === undefined ? null : (this.#byHash.get(hash) ?? null)
  }

  /**
   * The token's holder, or null for anything unknown, and for a device or child that no longer
   * works: past its end, idle too long, or a child whose device is either.
   */
  verify(token: string | undefined): TokenInfo | null {
    if (token === undefined || token.length < MIN_TOKEN_LENGTH) return null
    const info = this.#byHash.get(hashOf(token)) ?? null
    if (info === null || info.kind === 'api') return info
    return this.deviceOf(info) !== null ? info : null
  }

  /** The working device a device or child token belongs to; null for an api token or one ended. */
  deviceOf(info: TokenInfo): TokenInfo | null {
    const device = info.kind === 'child' ? this.byId(info.parentId ?? '') : info
    if (device?.kind !== 'device') return null
    return this.stateOf(device) === 'active' ? device : null
  }

  stateOf(device: TokenInfo): DeviceState {
    const now = this.#now().getTime()
    if (device.expiresAt !== null && now >= Date.parse(device.expiresAt)) return 'expired'
    const last = Date.parse(device.lastUsedAt ?? device.createdAt)
    return now - last >= DEVICE_IDLE_MS ? 'idle' : 'active'
  }

  /**
   * Notes a use of a device or child (and a child's device), at most once an hour each, so the
   * idle timeout counts from it. A failed write leaves the time in memory; the next one retries.
   */
  async touch(info: TokenInfo): Promise<void> {
    if (info.kind === 'api') return
    const device = info.kind === 'child' ? this.byId(info.parentId ?? '') : null
    const now = this.#now()
    for (const t of device === null ? [info] : [info, device]) {
      const current = this.byId(t.id)
      if (current === null) continue
      const last = Date.parse(current.lastUsedAt ?? current.createdAt)
      if (current.lastUsedAt !== null && now.getTime() - last < TOUCH_EVERY_MS) continue
      const lastUsedAt = now.toISOString()
      const expiresAt =
        current.kind === 'device'
          ? new Date(now.getTime() + DEVICE_LIFETIME_MS).toISOString()
          : current.expiresAt
      const hash = this.#hashById.get(t.id)
      if (hash !== undefined) this.#byHash.set(hash, { ...current, lastUsedAt, expiresAt })
      await this.#db.orm.update(tokens).set({ lastUsedAt, expiresAt }).where(eq(tokens.id, t.id))
    }
  }

  async create(name: string, scopes: readonly string[]): Promise<CreatedToken> {
    const token = newToken()
    const info: TokenInfo = {
      id: newId(),
      name,
      scopes: [...scopes],
      ephemeral: false,
      createdAt: this.#now().toISOString(),
      kind: 'api',
      parentId: null,
      expiresAt: null,
      lastUsedAt: null,
    }
    const hash = hashOf(token)
    await this.#db.orm
      .insert(tokens)
      .values({ id: info.id, name, hash, scopes: [...scopes], createdAt: info.createdAt })
    this.#put(hash, info)
    this.#scrubber.add(token)
    return { ...info, token }
  }

  /**
   * A paired device's token, not stored yet: pairing inserts `row` in the transaction that uses
   * up the code, then calls adopt(). The pairing counts as its first use.
   */
  newDevice(name: string, scopes: readonly string[]): NewDevice {
    const token = newToken()
    const now = this.#now()
    const info: TokenInfo = {
      id: newId(),
      name,
      scopes: [...scopes],
      ephemeral: false,
      createdAt: now.toISOString(),
      kind: 'device',
      parentId: null,
      expiresAt: new Date(now.getTime() + DEVICE_LIFETIME_MS).toISOString(),
      lastUsedAt: now.toISOString(),
    }
    const hash = hashOf(token)
    return {
      token,
      hash,
      info,
      row: {
        id: info.id,
        name,
        hash,
        scopes: [...scopes],
        createdAt: info.createdAt,
        kind: 'device',
        expiresAt: info.expiresAt,
        lastUsedAt: info.lastUsedAt,
      },
    }
  }

  /** Makes a stored device token from newDevice() known, once its row is in. */
  adopt(device: NewDevice): CreatedToken {
    this.#put(device.hash, device.info)
    this.#scrubber.add(device.token)
    return { ...device.info, token: device.token }
  }

  /**
   * A child of `device` (#75): stored, so it survives a restart, ending with its device. Its
   * scopes must already be checked against the device's (http/routes/auth.ts).
   */
  async createChild(
    device: TokenInfo,
    name: string,
    scopes: readonly string[],
  ): Promise<CreatedToken> {
    if (device.kind !== 'device') throw new TokenError('Only a device token makes children.')
    if (this.childrenOf(device.id).length >= MAX_CHILDREN) {
      throw new TokenError(`A device holds ${String(MAX_CHILDREN)} child tokens at most.`)
    }
    const token = newToken()
    const now = this.#now().toISOString()
    const info: TokenInfo = {
      id: newId(),
      name,
      scopes: [...scopes],
      ephemeral: false,
      createdAt: now,
      kind: 'child',
      parentId: device.id,
      expiresAt: null,
      lastUsedAt: now,
    }
    const hash = hashOf(token)
    await this.#db.orm.insert(tokens).values({
      id: info.id,
      name,
      hash,
      scopes: [...scopes],
      createdAt: now,
      kind: 'child',
      parentId: device.id,
      lastUsedAt: now,
    })
    this.#put(hash, info)
    this.#scrubber.add(token)
    return { ...info, token }
  }

  /** Registers a token that lives only as long as this process (the shell's bootstrap token). */
  addEphemeral(token: string, name: string, scopes: readonly string[]): TokenInfo {
    if (token.length < MIN_TOKEN_LENGTH) {
      throw new Error(`An ephemeral token must be at least ${String(MIN_TOKEN_LENGTH)} characters.`)
    }
    const info: TokenInfo = {
      id: newId(),
      name,
      scopes: [...scopes],
      ephemeral: true,
      createdAt: this.#now().toISOString(),
      kind: 'api',
      parentId: null,
      expiresAt: null,
      lastUsedAt: null,
    }
    this.#put(hashOf(token), info)
    this.#scrubber.add(token)
    return info
  }

  /** Makes a token that lives only as long as this process: the shell's one per window. */
  createEphemeral(name: string, scopes: readonly string[]): CreatedToken {
    const token = newToken()
    return { ...this.addEphemeral(token, name, scopes), token }
  }

  list(): TokenInfo[] {
    return [...this.#byHash.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  childrenOf(deviceId: string): TokenInfo[] {
    return this.list().filter((t) => t.kind === 'child' && t.parentId === deviceId)
  }

  /** The paired devices, oldest first, each with its state. */
  devices(): DeviceInfo[] {
    return this.list()
      .filter((t) => t.kind === 'device')
      .map((d) => ({
        id: d.id,
        name: d.name,
        scopes: d.scopes,
        pairedAt: d.createdAt,
        lastUsedAt: d.lastUsedAt,
        expiresAt: d.expiresAt,
        state: this.stateOf(d),
        children: this.childrenOf(d.id).length,
      }))
  }

  /**
   * Revokes a token; a device's children go with it, in the same delete. The database first: a
   * failed delete leaves every token as it was. Then whoever listens hears every id that ended.
   */
  async revoke(id: string): Promise<boolean> {
    const info = this.byId(id)
    if (info === null) return false
    const ids = [id, ...(info.kind === 'device' ? this.childrenOf(id).map((c) => c.id) : [])]
    if (!info.ephemeral) {
      await this.#db.orm.delete(tokens).where(or(eq(tokens.id, id), eq(tokens.parentId, id)))
    }
    for (const gone of ids) this.#drop(gone)
    this.#tell(ids)
    return true
  }

  /** Hears every token that ends: revoked here or by `cli devices revoke`, or a device that ran out. */
  onRevoked(listener: (ids: readonly string[]) => void): () => void {
    this.#revoked.add(listener)
    return () => {
      this.#revoked.delete(listener)
    }
  }

  #tell(ids: readonly string[]): void {
    if (ids.length === 0) return
    for (const listener of this.#revoked) listener(ids)
  }

  /**
   * Catches up with the database (#75): a device or child that `cli devices revoke` deleted while
   * core runs is dropped, and it and every device that has run out since are reported once, so
   * their open sockets close. Returns the ids reported.
   */
  async sync(): Promise<string[]> {
    // No device in memory, nothing to catch up with: every device is paired through this core.
    if (this.list().every((info) => info.kind === 'api')) return []
    const rows = await this.#db.orm
      .select({ id: tokens.id })
      .from(tokens)
      .where(inArray(tokens.kind, ['device', 'child']))
    const stored = new Set(rows.map((r) => r.id))
    const ended: string[] = []
    for (const info of this.list()) {
      if (info.kind === 'api') continue
      if (!stored.has(info.id)) {
        this.#drop(info.id)
        ended.push(info.id)
      }
    }
    for (const device of this.list()) {
      if (device.kind !== 'device' || this.#ended.has(device.id)) continue
      if (this.stateOf(device) === 'active') continue
      this.#ended.add(device.id)
      ended.push(device.id, ...this.childrenOf(device.id).map((c) => c.id))
    }
    this.#tell(ended)
    return ended
  }
}
