// `cli secrets list|set`: the names of the stored secrets, and storing one, against an existing
// data home. Never prints a value. Safe while core runs: SQLite takes turns, and core reads each
// secret from the database when it needs it.
import type { Config } from '../config.ts'
import { resolvePaths } from '../paths.ts'
import { fileProvider, keyringProvider } from '../secrets/key-provider.ts'
import { Scrubber } from '../secrets/scrubber.ts'
import { SecretNameError, SecretStore, type SecretInfo } from '../secrets/store.ts'
import { CliError, withDatabase } from './database.ts'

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

/**
 * Stores a secret, such as a Claude key or a bot token, replacing any value it had. The value
 * comes from stdin (cli.ts), never the command line, which other processes can read.
 */
export async function setSecret(config: Config, name: string, value: string): Promise<SecretInfo> {
  const v = value.trim()
  if (v === '') throw new CliError('No value: pipe or type it on stdin.')
  return await withStore(config, async (store) => {
    try {
      await store.set(name, v)
    } catch (err) {
      if (err instanceof SecretNameError) throw new CliError(err.message)
      throw err
    }
    const info = (await store.list()).find((s) => s.name === name)
    if (info === undefined) throw new Error(`"${name}" was not stored`)
    return info
  })
}
