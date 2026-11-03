// `cli secrets ...`: listing secret names and importing v0.1's, against an existing data home.
// Never prints a value. Safe while core runs: SQLite takes turns, and core reads each secret
// from the database when it needs it.
import type { Config } from '../config.ts'
import { resolvePaths } from '../paths.ts'
import { importLegacySecrets, type ImportReport } from '../secrets/import-legacy.ts'
import { fileProvider, keyringProvider } from '../secrets/key-provider.ts'
import { Scrubber } from '../secrets/scrubber.ts'
import { SecretStore, type SecretInfo } from '../secrets/store.ts'
import { legacyRootOf, withDatabase } from './database.ts'

function withStore<T>(config: Config, use: (store: SecretStore) => Promise<T>): Promise<T> {
  return withDatabase(config, async (db) => {
    const paths = resolvePaths(config.home)
    const keys =
      config.keyProvider === 'file'
        ? fileProvider(paths.devMasterKey)
        : keyringProvider(config.home)
    return await use(await SecretStore.open(db, await keys.loadOrCreateKey(), new Scrubber()))
  })
}

export const listSecrets = (config: Config): Promise<SecretInfo[]> =>
  withStore(config, (store) => store.list())

export async function importSecrets(
  config: Config,
  opts: { overwrite: boolean; withTelegram: boolean },
): Promise<ImportReport[]> {
  const root = legacyRootOf(config)
  return await withStore(config, (store) => importLegacySecrets(store, root, opts))
}
