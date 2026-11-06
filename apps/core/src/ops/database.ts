// The data home's database, for a CLI command. Safe while core runs: SQLite takes turns.
import { stat } from 'node:fs/promises'
import { exists } from '../backup/format.ts'
import { RESTORE_INTERRUPTED } from '../backup/restore.ts'
import type { Config } from '../config.ts'
import { openDatabase, type Db } from '../db/client.ts'
import { planMigrations } from '../db/migrate.ts'
import { CORE_MIGRATIONS } from '../db/sources.ts'
import { resolvePaths } from '../paths.ts'

/** A problem the CLI reports as one line, without a stack. */
export class CliError extends Error {
  override name = 'CliError'
}

export async function withDatabase<T>(config: Config, use: (db: Db) => Promise<T>): Promise<T> {
  const paths = resolvePaths(config.home)
  if (await exists(paths.restoreMarker)) throw new CliError(RESTORE_INTERRUPTED)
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
    return await use(db)
  } finally {
    db.close()
  }
}
