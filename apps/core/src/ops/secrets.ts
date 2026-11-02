// `cli secrets ...`: listing secret names and importing v0.1's, against an existing data home.
// Never prints a value. Safe while core runs: SQLite takes turns, and core reads each secret
// from the database when it needs it.
import { stat } from 'node:fs/promises'
import type { Config } from '../config.ts'
import { openDatabase } from '../db/client.ts'
import { planMigrations } from '../db/migrate.ts'
import { CORE_MIGRATIONS } from '../db/sources.ts'
import { resolvePaths } from '../paths.ts'
import { importLegacySecrets, type ImportReport } from '../secrets/import-legacy.ts'
import { fileProvider, keyringProvider } from '../secrets/key-provider.ts'
import { Scrubber } from '../secrets/scrubber.ts'
import { SecretStore, type SecretInfo } from '../secrets/store.ts'

export class CliError extends Error {
  override name = 'CliError'
}

async function withStore<T>(config: Config, use: (store: SecretStore) => Promise<T>): Promise<T> {
  const paths = resolvePaths(config.home)
  const missing = await stat(paths.db).then(
    () => false,
    () => true,
  )
  if (missing) throw new CliError(`No database in ${config.home} yet: start core once first.`)
  const db = openDatabase(paths.db)
  try {
    // Core's own tables are enough here; core applies everything else at its next start.
    if ((await planMigrations(db.sqlite, [CORE_MIGRATIONS])).pending.length > 0) {
      throw new CliError('The database needs migrating: start core once with this version first.')
    }
    const keys =
      config.keyProvider === 'file'
        ? fileProvider(paths.devMasterKey)
        : keyringProvider(config.home)
    return await use(await SecretStore.open(db, await keys.loadOrCreateKey(), new Scrubber()))
  } finally {
    db.close()
  }
}

export const listSecrets = (config: Config): Promise<SecretInfo[]> =>
  withStore(config, (store) => store.list())

export function importSecrets(config: Config, overwrite: boolean): Promise<ImportReport[]> {
  const root = config.legacyRoot
  if (root === null) {
    return Promise.reject(new CliError('Set WIDGETBUTLER_LEGACY_ROOT to the v0.1 checkout first.'))
  }
  return withStore(config, (store) => importLegacySecrets(store, root, { overwrite }))
}
