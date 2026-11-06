// `@silas/sdk/db`: the database a plugin sees as ctx.db, over one node:sqlite connection. Core's db
// module builds it for the data home, and testDb() for tests, so both run batches the same way.
import type { DatabaseSync } from 'node:sqlite'
import type { BatchItem } from 'drizzle-orm/batch'
import { drizzle, type NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite'
import type { PluginDb } from '../context.ts'

/** A built query run synchronously, the way node:sqlite's driver runs it when awaited. */
interface SyncRunnable {
  prepare(): { execute(): { sync(): unknown } }
}

/**
 * ctx.db over the connection. Its batch runs the statements in order in one synchronous
 * transaction, so no other plugin's await lands in the middle, and one failing rolls back all.
 */
export function pluginDb(sqlite: DatabaseSync): PluginDb {
  const orm: NodeSQLiteDatabase = drizzle({ client: sqlite })
  const batch = (statements: readonly BatchItem<'sqlite'>[]) =>
    new Promise<unknown[]>((resolve) => {
      resolve(
        statements.length === 0
          ? []
          : orm.transaction(() =>
              statements.map((s) => (s as unknown as SyncRunnable).prepare().execute().sync()),
            ),
      )
    })
  return Object.assign(orm, { batch }) as PluginDb
}
