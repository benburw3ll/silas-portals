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

/** How `set` and `rotate` treat the secret's earlier values in the log scrubber. */
export interface SetOptions {
  /**
   * Forget this secret's earlier values and keep masking only the new one: for a value that is
   * dead the moment the new one exists (the Echo bridge's commissioning state, a Find My
   * session). Never for a token an earlier value of which may still work: without it, every
   * earlier value stays masked for the life of the process.
   */
  replace?: boolean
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
  /** Per-name queue of writes and deletes, so a replace's forget never follows another write. */
  readonly #writes = new Map<string, Promise<unknown>>()
  /** Values of each name whose `set` was called and hasn't finished: a replace keeps them masked. */
  readonly #waiting = new Map<string, string[]>()

  private constructor(db: Db, key: Buffer, scrubber: Scrubber) {
    this.#db = db
    this.#key = key
    this.#scrubber = scrubber
  }

  /** Opens the store and registers every existing secret with the log scrubber. */
  static async open(db: Db, key: Buffer, scrubber: Scrubber): Promise<SecretStore> {
    const store = new SecretStore(db, key, scrubber)
    for (const row of await db.orm.select().from(secrets)) {
      scrubber.add(open(key, row.name, row), row.name)
    }
    return store
  }

  async get(name: string): Promise<string | null> {
    checkName(name)
    const [row] = await this.#db.orm.select().from(secrets).where(eq(secrets.name, name))
    if (row === undefined) return null
    const value = open(this.#key, name, row)
    this.#scrubber.add(value, name)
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

  /**
   * Writes one secret. The scrubber masks the new value before the row is written; with
   * `replace`, it forgets the secret's earlier values only after the write commits, so a failed
   * write leaves the stored value masked. Writes of one name run one at a time.
   */
  async set(name: string, value: string, options: SetOptions = {}): Promise<void> {
    checkName(name)
    // Masked from the call on, and kept while it waits behind other writes of the name.
    this.#scrubber.add(value, name)
    const waiting = this.#waiting.get(name) ?? []
    this.#waiting.set(name, [...waiting, value])
    try {
      await inTurn(this.#writes, name, async () => {
        const sealed = seal(this.#key, name, value)
        const row = { name, ...sealed, updatedAt: new Date().toISOString() }
        await this.#db.orm
          .insert(secrets)
          .values(row)
          .onConflictDoUpdate({
            target: secrets.name,
            set: { ...sealed, updatedAt: row.updatedAt },
          })
        if (options.replace !== true) return
        // In one step, so no log line runs between: forget the earlier values, then mask again
        // the ones still waiting to be written (this one among them).
        this.#scrubber.keepOnly(name, value)
        for (const v of this.#waiting.get(name) ?? []) this.#scrubber.add(v, name)
      })
    } finally {
      const left = [...(this.#waiting.get(name) ?? [])]
      left.splice(left.indexOf(value), 1)
      if (left.length > 0) this.#waiting.set(name, left)
      else this.#waiting.delete(name)
    }
  }

  async delete(name: string): Promise<boolean> {
    checkName(name)
    // In turn with the writes, so a delete called after a set lands after it.
    return inTurn(this.#writes, name, async () => {
      const deleted = await this.#db.orm
        .delete(secrets)
        .where(eq(secrets.name, name))
        .returning({ name: secrets.name })
      return deleted.length > 0
    })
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
   * new value is written the moment it is returned, so a rotated token is not lost. By default
   * a rotated token's old value stays masked for the life of the process; with `replace` the
   * scrubber forgets it once the new one is written, as `set` does.
   */
  async rotate(
    name: string,
    refresh: (current: string | null) => Promise<string>,
    options: SetOptions = {},
  ): Promise<string> {
    checkName(name)
    return inTurn(this.#locks, name, async () => {
      const next = await refresh(await this.get(name))
      await this.set(name, next, options)
      return next
    })
  }
}

/** Runs `run` after every earlier run queued under `name`, whether those failed or not. */
async function inTurn<T>(
  queues: Map<string, Promise<unknown>>,
  name: string,
  run: () => Promise<T>,
): Promise<T> {
  const previous = queues.get(name) ?? Promise.resolve()
  const mine = previous.catch(() => undefined).then(run)
  queues.set(name, mine)
  try {
    return await mine
  } finally {
    if (queues.get(name) === mine) queues.delete(name)
  }
}
