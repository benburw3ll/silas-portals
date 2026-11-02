// One SQLite file per data home, through Node's built-in node:sqlite (no native addon; ADR-0003).
import { DatabaseSync } from 'node:sqlite'
import { drizzle, type NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite'

export interface Db {
  /** The raw connection: migrations, backups, PRAGMAs and the odd FTS query. */
  sqlite: DatabaseSync
  /** Typed queries through Drizzle. */
  orm: NodeSQLiteDatabase
  close: () => void
}

export function openDatabase(file: string): Db {
  const sqlite = new DatabaseSync(file)
  // WAL lets readers run while one writer commits; NORMAL is durable enough with WAL.
  sqlite.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `)
  const orm = drizzle({ client: sqlite })
  return {
    sqlite,
    orm,
    close: () => {
      if (sqlite.isOpen) sqlite.close()
    },
  }
}
