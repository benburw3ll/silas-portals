// `cli ai import-ledger <file>...`: adds v0.1's AI cost logs to core's ledger, once, so the caps
// keep counting v0.1's spend (ai/legacy-import.ts). Safe while core runs, and to run again.
import { readFile } from 'node:fs/promises'
import { pino } from 'pino'
import { importLegacyLedger, type LedgerImport } from '../ai/legacy-import.ts'
import type { Config } from '../config.ts'
import { ProfileStore } from '../profile/store.ts'
import { CliError, withDatabase } from './database.ts'

export async function importLedger(
  config: Config,
  files: readonly string[],
): Promise<LedgerImport[]> {
  // Every file is read first, so a wrong path imports nothing.
  const logs = await Promise.all(
    files.map(async (file) => {
      try {
        return { file, text: await readFile(file, 'utf8') }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? 'unreadable'
        throw new CliError(`Could not read ${file} (${code}), so nothing was imported.`)
      }
    }),
  )
  return await withDatabase(config, async (db) => {
    const profile = await ProfileStore.open(db, pino({ level: 'silent' }))
    return importLegacyLedger(db, logs, profile.timeZone())
  })
}
