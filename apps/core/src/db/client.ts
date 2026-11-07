// One SQLite file per data home, through Node's built-in node:sqlite (no native addon; ADR-0003).
// Only this module opens the database; plugins reach it as ctx.db, awaited (ADR-0020 rule 10).
import { DatabaseSync } from 'node:sqlite'
import type { PluginDb } from '@silas/sdk'
import { pluginDb } from '@silas/sdk/db'
import { drizzle, type NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite'

export interface Db {
  /** The raw connection: migrations, backups, PRAGMAs and the odd FTS query. */
  sqlite: DatabaseSync
  /** Typed queries through Drizzle. */
  orm: NodeSQLiteDatabase
  /** What plugins get as ctx.db: awaited queries and batches, no callback transactions. */
  plugins: PluginDb
  close: () => void
}

export function openDatabase(file: string): Db {
  const sqlite = new DatabaseSync(file)
  // WAL lets readers run while one writer commits; NORMAL is durable enough with WAL.
  // secure_delete zeroes deleted and overwritten rows, so they don't linger in free pages. It holds
  // per connection only, so it is set here, where every connection to the live database opens.
  sqlite.exec(`
    PRAGMA secure_delete = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `)
  const orm = drizzle({ client: sqlite })
  return {
    sqlite,
    orm,
    plugins: pluginDb(sqlite),
    close: () => {
      if (sqlite.isOpen) sqlite.close()
    },
  }
}

/** Whether the database has this table yet: false before the migration that makes it. */
export function hasTable(db: Db, name: string): boolean {
  return (
    db.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
    undefined
  )
}
