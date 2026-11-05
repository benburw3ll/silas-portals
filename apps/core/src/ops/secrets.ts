// `cli secrets ...`: listing secret names, importing v0.1's, and handing Ring's token back to
// v0.1 for a rollback, against an existing data home. Never prints a value. Safe while core
// runs: SQLite takes turns, and core reads each secret from the database when it needs it.
import type { Config } from '../config.ts'
import type { Db } from '../db/client.ts'
import { resolvePaths } from '../paths.ts'
import { readMode } from '../plugins/modes.ts'
import {
  exportLegacyRingToken,
  importLegacyRingToken,
  importLegacySecrets,
  importLegacyWhoopTokens,
  type ExportReport,
  type ImportReport,
} from '../secrets/import-legacy.ts'
import { fileProvider, keyringProvider } from '../secrets/key-provider.ts'
import { Scrubber } from '../secrets/scrubber.ts'
import { SecretStore, type SecretInfo } from '../secrets/store.ts'
import { legacyRootOf, withDatabase } from './database.ts'

function withStore<T>(config: Config, use: (store: SecretStore, db: Db) => Promise<T>): Promise<T> {
  return withDatabase(config, async (db) => {
    const paths = resolvePaths(config.home)
    const keys =
      config.keyProvider === 'file'
        ? fileProvider(paths.devMasterKey)
        : keyringProvider(config.home)
    return await use(await SecretStore.open(db, await keys.loadOrCreateKey(), new Scrubber()), db)
  })
}

/** The Ring plugin's id, whose saved mode decides whether its token may go back to v0.1. */
const RING_PLUGIN = 'ring'

export const listSecrets = (config: Config): Promise<SecretInfo[]> =>
  withStore(config, (store) => store.list())

export async function importSecrets(
  config: Config,
  opts: {
    overwrite: boolean
    withTelegram: boolean
    withWhoopTokens?: boolean
    withRingToken?: boolean
  },
): Promise<ImportReport[]> {
  const root = legacyRootOf(config)
  return await withStore(config, async (store) => {
    const reports = await importLegacySecrets(store, root, opts)
    // WHOOP's cutover: its rotating tokens, after the static secrets (its client among them).
    if (opts.withWhoopTokens === true) {
      reports.push(await importLegacyWhoopTokens(store, root, { overwrite: opts.overwrite }))
    }
    // Ring's cutover: its rotating refresh token.
    if (opts.withRingToken === true) {
      reports.push(await importLegacyRingToken(store, root, { overwrite: opts.overwrite }))
    }
    return reports
  })
}

/**
 * Ring's rollback: core's `ring.token` back into v0.1's `secrets\ring-token.json`, only while
 * the Ring plugin's saved mode is shadow (nothing saved counts as shadow: it never cut over).
 */
export async function exportRingToken(config: Config): Promise<ExportReport> {
  const root = legacyRootOf(config)
  return await withStore(config, async (store, db) => {
    const inShadow = ((await readMode(db, RING_PLUGIN)) ?? 'shadow') === 'shadow'
    return await exportLegacyRingToken(store, root, { inShadow })
  })
}
