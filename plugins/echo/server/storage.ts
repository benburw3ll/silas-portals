// matter.js's key/value storage, kept in one secret of the portal's, `echo.matter-state`
// (ADR-0034 decision 6): the commissioning state (fabric credentials, sessions, counters, the
// passcode) is encrypted in core's database and sealed by every backup, never a file.
//
// Every write is the whole store as one value, base64-wrapped (one opaque string for the log
// scrubber, never the labels inside it), saved with one ctx.secrets.set(): one row replaced in one
// statement. A failed set leaves the last good value; the store stays dirty and is written again
// with the next change and on stop ("write the new state, then swap"). Writes are coalesced to at
// most one a second, plus one on stop. Import "./matter-env.ts" before this module.
import {
  Environment,
  fromJson,
  MemoryStorageDriver,
  StorageService,
  toJson,
  type SupportedStorageTypes,
} from '@matter/main'
import type { PluginLogger, PluginSecrets } from '@silas/sdk'
import { STATE_SECRET } from './schema.ts'

/** The least time between two writes of the state. */
export const WRITE_EVERY_MS = 1_000

type Store = Record<string, Record<string, SupportedStorageTypes>>

/** The stored value: the store as JSON, base64-wrapped. */
export const wrap = (store: Store): string =>
  Buffer.from(toJson(store as SupportedStorageTypes), 'utf8').toString('base64')

/** The store from a stored value; an empty one for none. */
export const unwrap = (raw: string | null): Store =>
  raw === null ? {} : (fromJson(Buffer.from(raw, 'base64').toString('utf8')) as Store)

export interface StateHome {
  secrets: PluginSecrets
  log: PluginLogger
  /** The clock coalescing reads; the tests' fake one. */
  now?: () => number
}

/** One open state: matter.js reads and writes it in memory, and it is saved as above. */
export class SecretsStorageDriver extends MemoryStorageDriver {
  readonly #home: StateHome
  readonly #now: () => number
  #chain: Promise<void> = Promise.resolve()
  #dirty = false
  #timer: NodeJS.Timeout | undefined
  #lastWrite = Number.NEGATIVE_INFINITY
  /** Writes made and failed, for the tests and the portal's own counts. */
  readonly stats = { writes: 0, failed: 0 }

  private constructor(home: StateHome, store: Store) {
    super(store)
    this.#home = home
    this.#now = home.now ?? (() => Date.now())
  }

  static async open(home: StateHome): Promise<SecretsStorageDriver> {
    const driver = new SecretsStorageDriver(home, unwrap(await home.secrets.get(STATE_SECRET)))
    driver.initialize()
    return driver
  }

  override set(
    contexts: string[],
    keyOrValues: string | Record<string, SupportedStorageTypes>,
    value?: SupportedStorageTypes,
  ): void {
    // MemoryStorageDriver's set is overloaded; forward as given.
    ;(super.set as (c: string[], k: unknown, v?: unknown) => void)(contexts, keyOrValues, value)
    this.#changed()
  }

  override delete(contexts: string[], key: string): void {
    super.delete(contexts, key)
    this.#changed()
  }

  override clearAll(contexts: string[]): void {
    super.clearAll(contexts)
    this.#changed()
  }

  /** Marks the store changed and writes it within WRITE_EVERY_MS. */
  #changed(): void {
    this.#dirty = true
    if (this.#timer !== undefined) return
    const wait = Math.max(0, this.#lastWrite + WRITE_EVERY_MS - this.#now())
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      this.#write()
    }, wait)
  }

  /** Queues one write of the whole store as it is now. */
  #write(): void {
    this.#chain = this.#chain.then(async () => {
      if (!this.#dirty) return
      // Built whole first, then saved in one set: a failure leaves the last good value.
      this.#dirty = false
      this.#lastWrite = this.#now()
      try {
        const snapshot = wrap(this.store as Store)
        // A replace: core's log scrubber forgets the state's last value once this one is saved,
        // so it doesn't grow with every write (condition 7).
        await this.#home.secrets.set(STATE_SECRET, snapshot, { replace: true })
        this.stats.writes++
      } catch (err) {
        this.stats.failed++
        this.#dirty = true
        this.#home.log.warn(
          { error: err instanceof Error ? err.name : typeof err },
          'echo state write failed; kept the last good one',
        )
      }
    })
  }

  /** Writes what is pending now, and waits for it. */
  async flush(): Promise<void> {
    clearTimeout(this.#timer)
    this.#timer = undefined
    this.#write()
    await this.#chain
  }

  override async close(): Promise<void> {
    await this.flush()
    await super.close()
  }
}

/** The driver id matter.js knows the portal's storage by. */
const DRIVER_ID = 'silas-secrets'
/** Where each matter.js namespace (a node's id) keeps its state. */
const homes = new Map<string, StateHome>()
/** The open driver of each namespace, so the bridge can flush it on stop. */
export const openDrivers = new Map<string, SecretsStorageDriver>()

/** Registers the only storage driver matter.js may use in this process, once. */
export function installSecretsStorage(): void {
  const service = Environment.default.get(StorageService)
  if (service.isConfigured) return
  service.registerDriver({
    id: DRIVER_ID,
    async create(namespace) {
      const home = homes.get(namespace.namespace)
      if (home === undefined) throw new Error('no state home for this matter.js namespace')
      const driver = await SecretsStorageDriver.open(home)
      openDrivers.set(namespace.namespace, driver)
      return driver
    },
  })
  service.defaultDriver = DRIVER_ID
}

/** Says where a node's namespace keeps its state. */
export function homeFor(namespace: string, home: StateHome): void {
  homes.set(namespace, home)
}
