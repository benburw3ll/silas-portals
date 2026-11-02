// The secret store: only core ever sees secret values, and never logs them (ADR-0004).
import { eq } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { secrets } from '../db/schema/core.ts'
import { open, seal } from './crypto.ts'
import type { Scrubber } from './scrubber.ts'

const NAME = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/

export class SecretNameError extends Error {
  override name = 'SecretNameError'
}

function checkName(name: string): void {
  if (name.length > 100 || !NAME.test(name)) {
    throw new SecretNameError(
      `"${name}" is not a valid secret name: use lowercase words joined by "." or "-", like "telegram.bot-token".`,
    )
  }
}

export interface SecretInfo {
  name: string
  updatedAt: string
}

export class SecretStore {
  readonly #db: Db
  readonly #key: Buffer
  readonly #scrubber: Scrubber
  /** Per-name queue, so rotations of one secret never interleave. */
  readonly #locks = new Map<string, Promise<unknown>>()

  private constructor(db: Db, key: Buffer, scrubber: Scrubber) {
    this.#db = db
    this.#key = key
    this.#scrubber = scrubber
  }

  /** Opens the store and registers every existing secret with the log scrubber. */
  static async open(db: Db, key: Buffer, scrubber: Scrubber): Promise<SecretStore> {
    const store = new SecretStore(db, key, scrubber)
    for (const row of await db.orm.select().from(secrets)) {
      scrubber.add(open(key, row.name, row))
    }
    return store
  }

  async get(name: string): Promise<string | null> {
    checkName(name)
    const [row] = await this.#db.orm.select().from(secrets).where(eq(secrets.name, name))
    if (row === undefined) return null
    const value = open(this.#key, name, row)
    this.#scrubber.add(value)
    return value
  }

  async has(name: string): Promise<boolean> {
    checkName(name)
    const [row] = await this.#db.orm
      .select({ name: secrets.name })
      .from(secrets)
      .where(eq(secrets.name, name))
    return row !== undefined
  }

  async set(name: string, value: string): Promise<void> {
    checkName(name)
    this.#scrubber.add(value)
    const sealed = seal(this.#key, name, value)
    const row = { name, ...sealed, updatedAt: new Date().toISOString() }
    await this.#db.orm
      .insert(secrets)
      .values(row)
      .onConflictDoUpdate({ target: secrets.name, set: { ...sealed, updatedAt: row.updatedAt } })
  }

  async delete(name: string): Promise<boolean> {
    checkName(name)
    const deleted = await this.#db.orm
      .delete(secrets)
      .where(eq(secrets.name, name))
      .returning({ name: secrets.name })
    return deleted.length > 0
  }

  /** Names and update times only; values never leave the store this way. */
  async list(): Promise<SecretInfo[]> {
    return this.#db.orm
      .select({ name: secrets.name, updatedAt: secrets.updatedAt })
      .from(secrets)
      .orderBy(secrets.name)
  }

  /**
   * Read, refresh and write one secret with no other rotation of it in between. `refresh` gets
   * the current value and returns the new one (for example after a token refresh call); the
   * new value is written the moment it is returned, so a rotated token is not lost.
   */
  async rotate(name: string, refresh: (current: string | null) => Promise<string>): Promise<string> {
    checkName(name)
    const previous = this.#locks.get(name) ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(async () => {
      const next = await refresh(await this.get(name))
      await this.set(name, next)
      return next
    })
    this.#locks.set(name, run)
    try {
      return await run
    } finally {
      if (this.#locks.get(name) === run) this.#locks.delete(name)
    }
  }
}
