// The owner's consent grid (#112) as a per-home setting: one `settings` row (owner "consent", key
// "grid"), shaped like the AI caps' (ai/caps.ts). The grid is kept in memory, read when core
// starts (and by a command before it uses one) and replaced on every change, because the readers
// ask synchronously (the memory store's policy, a prompt's tools). Only the owner changes it,
// through admin HTTP (/v1/consent, the hub). A stored value is read leniently, cell by cell; a
// change is strict, and `secret` is refused in the type and here.
import { and, eq } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'
import {
  copyGrid,
  gridAllows,
  isConsentClass,
  isConsentDestination,
  readGrid,
  type ConsentClass,
  type ConsentDestination,
  type ConsentGrid,
} from './grid.ts'

const OWNER = 'consent'
const KEY = 'grid'

export const CONSENT_ERRORS = ['secret', 'unknown_class', 'unknown_destination', 'invalid'] as const
export type ConsentErrorCode = (typeof CONSENT_ERRORS)[number]

/** A change that doesn't fit; the message says why, and names no data. */
export class ConsentError extends Error {
  override name = 'ConsentError'
  readonly code: ConsentErrorCode

  constructor(code: ConsentErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

/** A change to one cell, checked: `secret` is never a class here. */
export interface ConsentChange {
  class: ConsentClass
  destination: ConsentDestination
  allowed: boolean
}

/** One cell's change, as the route and a test give it, checked: a ConsentError says why not. */
export function checkChange(cls: unknown, destination: unknown, allowed: unknown): ConsentChange {
  if (cls === 'secret') {
    throw new ConsentError('secret', 'Secrets never leave the hub: no setting can allow them.')
  }
  if (!isConsentClass(cls)) throw new ConsentError('unknown_class', 'Not one of the data classes.')
  if (!isConsentDestination(destination)) {
    throw new ConsentError('unknown_destination', 'Not one of the places data may go.')
  }
  if (typeof allowed !== 'boolean') throw new ConsentError('invalid', '`allowed` is true or false.')
  return { class: cls, destination, allowed }
}

export class ConsentStore {
  readonly #db: Db
  #grid: ConsentGrid

  constructor(db: Db, grid: ConsentGrid) {
    this.#db = db
    this.#grid = grid
  }

  /** The home's grid, read once: what every reader asks until the next change. */
  static async open(db: Db): Promise<ConsentStore> {
    const [row] = await db.orm
      .select({ value: settings.value })
      .from(settings)
      .where(and(eq(settings.owner, OWNER), eq(settings.key, KEY)))
    return new ConsentStore(db, readGrid(row?.value))
  }

  /** The grid now. */
  grid(): ConsentGrid {
    return this.#grid
  }

  /** Whether data of this class may go there now: never `secret`, always the hub PC's screens. */
  allows(cls: unknown, to: unknown): boolean {
    return gridAllows(this.#grid, cls, to)
  }

  /**
   * Changes one cell and keeps the whole grid; rejects with a ConsentError for `secret` or a class
   * or destination that isn't one. Answers the cell as it was and the grid after.
   */
  set(
    cls: unknown,
    destination: unknown,
    allowed: unknown,
    at = new Date(),
  ): Promise<{ before: boolean; grid: ConsentGrid }> {
    return Promise.resolve().then(() => this.#set(checkChange(cls, destination, allowed), at))
  }

  #set(change: ConsentChange, at: Date): { before: boolean; grid: ConsentGrid } {
    // Read, change and write in one transaction, as the caps are, so two changes at once can't
    // undo each other; the grid in memory follows what was written.
    const grid = this.#db.orm.transaction(
      (tx) => {
        const [row] = tx
          .select({ value: settings.value })
          .from(settings)
          .where(and(eq(settings.owner, OWNER), eq(settings.key, KEY)))
          .all()
        const value = copyGrid(readGrid(row?.value))
        value[change.class][change.destination] = change.allowed
        const updatedAt = at.toISOString()
        tx.insert(settings)
          .values({ owner: OWNER, key: KEY, value, updatedAt })
          .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
          .run()
        return readGrid(value)
      },
      { behavior: 'immediate' },
    )
    const before = this.#grid[change.class][change.destination]
    this.#grid = grid
    return { before, grid }
  }
}
