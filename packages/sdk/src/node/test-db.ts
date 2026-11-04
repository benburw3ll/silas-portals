// `@widgetbutler/sdk/testing/db`: an in-memory database for plugin server tests, with the plugin's own migrations applied in
// order, the way core applies them at startup (apps/core/src/db/migrate.ts).
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { drizzle } from 'drizzle-orm/node-sqlite'
import type { PluginDb } from '../context.ts'

// Node only, so it has its own entry and tsconfig: widget tests and the UI never load it.

/** A fresh in-memory database; pass a plugin's migrations folder to create its tables. */
export function testDb(migrations: URL | null = null): PluginDb {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec('PRAGMA foreign_keys = ON')
  if (migrations !== null) {
    const dir = fileURLToPath(migrations)
    const ids = readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()
    for (const id of ids) sqlite.exec(readFileSync(join(dir, id, 'migration.sql'), 'utf8'))
  }
  return drizzle({ client: sqlite })
}
