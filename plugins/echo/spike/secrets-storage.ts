// Spike for #492: matter.js's key/value storage kept in one plugin secret (ctx.secrets), so the
// commissioning state (fabric credentials, counters, the passcode) is encrypted in core's
// database and sealed by every backup, never a plain file in the data home.
//
// Every change writes the whole store as one value with ctx.secrets.set: one row replaced in one
// statement, so a write that fails leaves the last good snapshot in place, and the next change
// writes a complete snapshot again ("write the new state, then swap").
import {
  Environment,
  fromJson,
  MemoryStorageDriver,
  StorageService,
  toJson,
  type SupportedStorageTypes,
} from '@matter/main'
import type { PluginSecrets } from '@silas/sdk'

type Store = Record<string, Record<string, SupportedStorageTypes>>

export interface DriverStats {
  writes: number
  failedWrites: number
  bytes: number
}

export class SecretsStorageDriver extends MemoryStorageDriver {
  readonly #secrets: PluginSecrets
  readonly #name: string
  #chain: Promise<void> = Promise.resolve()
  #dirty = false
  readonly stats: DriverStats = { writes: 0, failedWrites: 0, bytes: 0 }

  private constructor(secrets: PluginSecrets, name: string, store: Store) {
    super(store)
    this.#secrets = secrets
    this.#name = name
  }

  static async open(secrets: PluginSecrets, name: string): Promise<SecretsStorageDriver> {
    const raw = await secrets.get(name)
    const store = raw === null ? {} : (fromJson(raw) as Store)
    const driver = new SecretsStorageDriver(secrets, name, store)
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
    this.#persist()
  }

  override delete(contexts: string[], key: string): void {
    super.delete(contexts, key)
    this.#persist()
  }

  override clearAll(contexts: string[]): void {
    super.clearAll(contexts)
    this.#persist()
  }

  /** Snapshot now (synchronously), write in order. A failed write keeps the last good value. */
  #persist(): void {
    const snapshot = toJson(this.store as SupportedStorageTypes)
    this.#chain = this.#chain.then(async () => {
      try {
        await this.#secrets.set(this.#name, snapshot)
        this.stats.writes++
        this.stats.bytes = snapshot.length
        this.#dirty = false
      } catch {
        this.stats.failedWrites++
        this.#dirty = true
      }
    })
  }

  async flush(): Promise<void> {
    await this.#chain
    if (this.#dirty) {
      // The last write failed: try the current snapshot once more before giving up.
      this.#persist()
      await this.#chain
    }
  }

  override async close(): Promise<void> {
    await this.flush()
    await super.close()
  }
}

/** Namespace (a node's id) to the secrets that hold its state. One driver per open namespace. */
const homes = new Map<string, { secrets: PluginSecrets; name: string }>()
export const openDrivers = new Map<string, SecretsStorageDriver>()

export const SECRETS_DRIVER_ID = 'silas-secrets'

/** Registers the only storage driver matter.js may use in this process. */
export function installSecretsStorage(): void {
  const service = Environment.default.get(StorageService)
  if (service.isConfigured) return
  service.registerDriver({
    id: SECRETS_DRIVER_ID,
    async create(namespace) {
      const home = homes.get(namespace.namespace)
      if (home === undefined) {
        throw new Error(`No secrets home for matter.js namespace "${namespace.namespace}"`)
      }
      const driver = await SecretsStorageDriver.open(home.secrets, home.name)
      openDrivers.set(namespace.namespace, driver)
      return driver
    },
  })
  service.defaultDriver = SECRETS_DRIVER_ID
}

/** Says which secrets a node's namespace lives in. */
export function homeFor(namespace: string, secrets: PluginSecrets, name: string): void {
  homes.set(namespace, { secrets, name })
}
