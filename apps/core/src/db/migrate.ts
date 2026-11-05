// Applies drizzle-kit's SQL migrations, one folder per owner (core, then each plugin).
// Every migration runs in its own transaction and is recorded with a checksum. A database
// that has migrations this app doesn't know (a newer app wrote it) is refused, not touched.
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

export interface MigrationSource {
  /** "core" or a plugin id. */
  owner: string
  /** Folder of drizzle-kit migrations: <id>/migration.sql, ids sorting in apply order. */
  dir: string
}

export interface Migration {
  id: string
  sql: string
  checksum: string
}

export class DatabaseNewerError extends Error {
  override name = 'DatabaseNewerError'
}
export class MigrationChangedError extends Error {
  override name = 'MigrationChangedError'
}

/** Line endings are normalised, so a CRLF checkout doesn't look like an edited migration. */
export const checksumOf = (sql: string): string =>
  createHash('sha256').update(sql.replaceAll('\r\n', '\n')).digest('hex')

export async function loadMigrations(dir: string): Promise<Migration[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((err: unknown) => {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  })
  const ids = entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
  return Promise.all(
    ids.map(async (id) => {
      const sql = await readFile(join(dir, id, 'migration.sql'), 'utf8')
      return { id, sql, checksum: checksumOf(sql) }
    }),
  )
}

export interface MigrateOptions {
  /** Runs once before the first pending migration of a database that already has data. */
  beforeApply?: () => Promise<void>
}

export interface MigrateResult {
  applied: { owner: string; id: string }[]
}

interface AppliedRow {
  owner: string
  id: string
  checksum: string
}

export interface MigrationPlan {
  /** How many migrations the database already has, across all owners. */
  applied: number
  pending: { owner: string; migration: Migration }[]
}

/**
 * What migrate() would do, without changing anything. Throws if the database is newer than
 * this app or a migration was edited after it was applied.
 */
export async function planMigrations(
  sqlite: DatabaseSync,
  sources: readonly MigrationSource[],
): Promise<MigrationPlan> {
  const hasTable =
    sqlite
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_migrations'")
      .get() !== undefined
  const rows = hasTable
    ? (sqlite
        .prepare('SELECT owner, id, checksum FROM _migrations')
        .all() as unknown as AppliedRow[])
    : []

  const pending: { owner: string; migration: Migration }[] = []
  for (const source of sources) {
    const known = await loadMigrations(source.dir)
    const knownById = new Map(known.map((m) => [m.id, m]))
    const applied = rows.filter((r) => r.owner === source.owner)
    for (const row of applied) {
      const m = knownById.get(row.id)
      if (m === undefined) {
        throw new DatabaseNewerError(
          `The database has migration ${source.owner}/${row.id}, which this version of Silas Portals doesn't know. ` +
            'It was probably written by a newer version: update the app, or restore a backup.',
        )
      }
      if (m.checksum !== row.checksum) {
        throw new MigrationChangedError(
          `Migration ${source.owner}/${row.id} changed after it was applied. Merged migrations must never be edited; add a new one instead.`,
        )
      }
    }
    const appliedIds = new Set(applied.map((r) => r.id))
    for (const m of known)
      if (!appliedIds.has(m.id)) pending.push({ owner: source.owner, migration: m })
  }
  return { applied: rows.length, pending }
}

export async function migrate(
  sqlite: DatabaseSync,
  sources: readonly MigrationSource[],
  opts: MigrateOptions = {},
): Promise<MigrateResult> {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      owner TEXT NOT NULL,
      id TEXT NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL,
      PRIMARY KEY (owner, id)
    ) STRICT
  `)
  // Check everything before changing anything.
  const { applied, pending } = await planMigrations(sqlite, sources)
  if (pending.length > 0 && applied > 0) await opts.beforeApply?.()

  const record = sqlite.prepare(
    'INSERT INTO _migrations (owner, id, checksum, applied_at) VALUES (?, ?, ?, ?)',
  )
  for (const { owner, migration } of pending) {
    sqlite.exec('BEGIN IMMEDIATE')
    try {
      sqlite.exec(migration.sql)
      record.run(owner, migration.id, migration.checksum, new Date().toISOString())
      sqlite.exec('COMMIT')
    } catch (err) {
      sqlite.exec('ROLLBACK')
      throw new Error(`Migration ${owner}/${migration.id} failed and was rolled back`, {
        cause: err,
      })
    }
  }
  return { applied: pending.map(({ owner, migration }) => ({ owner, id: migration.id })) }
}
