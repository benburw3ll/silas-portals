// `cli db stats` and the doctor's "Database size" check (#1150): how big the database is, how it
// splits between core and the portals, and whether SQLite finds it sound. Read-only: no VACUUM, no
// checkpoint, no write, so it is safe while core runs. It reads counts and sizes only, never a
// row's contents, a table's values or a secret.
import type { DatabaseSync } from 'node:sqlite'
import { stat } from 'node:fs/promises'
import type { Config } from '../config.ts'
import type { Db } from '../db/client.ts'
import { resolvePaths } from '../paths.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import { withDatabase } from './database.ts'

/** The doctor warns past these (decimal megabytes, as the doctor prints them). */
export const LIMITS = {
  /** The database as a whole. */
  databaseBytes: 500e6,
  /** A write-ahead log this big isn't being checkpointed. */
  walBytes: 64e6,
  /** A table this long with no index besides its key makes every lookup a full scan. */
  unindexedRows: 100_000,
  /** "One portal holds most of it" only means something once the database has some size. */
  shareFloorBytes: 50e6,
} as const

/** The owner of tables that carry no portal's prefix: core's own. */
export const CORE_OWNER = 'core'

export interface TableStats {
  name: string
  /** The portal whose `<id>_` prefix it carries, or "core". */
  owner: string
  /** "virtual" is a module's table (FTS5), "shadow" one of the tables that module keeps for it. */
  kind: 'table' | 'virtual' | 'shadow'
  /** Null when the table can't be counted (a virtual table whose module isn't loaded). */
  rows: number | null
  /** The table's pages and its indexes', from `dbstat`; null when this SQLite has no `dbstat`. */
  bytes: number | null
  /** Whether it has an index besides its key; null for virtual and shadow tables. */
  indexed: boolean | null
}

export interface OwnerStats {
  owner: string
  tables: number
  rows: number
  bytes: number | null
}

export interface DbStats {
  /** The database file and its write-ahead log on disk; 0 when there is none (or in memory). */
  fileBytes: number
  walBytes: number
  pageSize: number
  pages: number
  freePages: number
  /** What the database holds: its pages, or the file when that is larger (a WAL not yet merged). */
  sizeBytes: number
  /** `PRAGMA quick_check`'s answer: ["ok"] when sound, else its problems (10 at most). */
  quickCheck: string[]
  /** Whether this SQLite build has the `dbstat` table, so bytes per table are known. */
  bytesKnown: boolean
  tables: TableStats[]
  /** Core and each portal with tables, largest first. */
  owners: OwnerStats[]
}

export interface DbStatsOptions {
  /** The database file, for its size and its WAL's; none for an in-memory database. */
  file?: string
  /** The portals whose `<id>_` prefix groups their tables; every compiled-in portal by default. */
  pluginIds?: readonly string[]
  /** Answers `PRAGMA quick_check`; tests stub a problem. */
  quickCheck?: ((sqlite: DatabaseSync) => string[]) | undefined
}

export const runQuickCheck = (sqlite: DatabaseSync): string[] =>
  (sqlite.prepare('PRAGMA quick_check(10)').all() as { quick_check: string }[]).map(
    (r) => r.quick_check,
  )

const sizeOf = (file: string): Promise<number> =>
  stat(file).then(
    (s) => s.size,
    () => 0,
  )

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`

const pragmaNumber = (sqlite: DatabaseSync, name: string): number => {
  const row = sqlite.prepare(`PRAGMA ${name}`).get() as Record<string, unknown> | undefined
  return Number(row?.[name] ?? 0)
}

/** Bytes per table (its indexes included), or null when this build has no `dbstat`. */
function bytesPerTable(sqlite: DatabaseSync): Map<string, number> | null {
  let rows: { name: string; bytes: number }[]
  try {
    rows = sqlite
      .prepare('SELECT name, SUM(pgsize) AS bytes FROM dbstat GROUP BY name')
      .all() as unknown as { name: string; bytes: number }[]
  } catch {
    return null
  }
  const tableOf = new Map(
    (
      sqlite.prepare("SELECT name, tbl_name FROM sqlite_schema WHERE type = 'index'").all() as {
        name: string
        tbl_name: string
      }[]
    ).map((r) => [r.name, r.tbl_name]),
  )
  const out = new Map<string, number>()
  for (const { name, bytes } of rows) {
    const table = tableOf.get(name) ?? name
    out.set(table, (out.get(table) ?? 0) + bytes)
  }
  return out
}

/** The owner of a table: the portal with the longest matching prefix, else core. */
function ownerOf(table: string, prefixes: readonly (readonly [string, string])[]): string {
  for (const [prefix, id] of prefixes) if (table.startsWith(prefix)) return id
  return CORE_OWNER
}

export async function dbStats(db: Db, opts: DbStatsOptions = {}): Promise<DbStats> {
  const { sqlite } = db
  const ids = opts.pluginIds ?? PLUGINS.map((p) => p.manifest.id)
  const prefixes = ids
    .map((id) => [`${id.replaceAll('-', '_')}_`, id] as const)
    .sort((a, b) => b[0].length - a[0].length)
  const [fileBytes, walBytes] =
    opts.file === undefined
      ? [0, 0]
      : await Promise.all([sizeOf(opts.file), sizeOf(`${opts.file}-wal`)])
  const pageSize = pragmaNumber(sqlite, 'page_size')
  const pages = pragmaNumber(sqlite, 'page_count')
  const freePages = pragmaNumber(sqlite, 'freelist_count')
  const quickCheck = (opts.quickCheck ?? runQuickCheck)(sqlite)
  const bytes = bytesPerTable(sqlite)

  const listed = (
    sqlite.prepare("SELECT name, type FROM pragma_table_list WHERE schema = 'main'").all() as {
      name: string
      type: string
    }[]
  ).filter(
    (t): t is { name: string; type: TableStats['kind'] } =>
      !t.name.startsWith('sqlite_') &&
      (t.type === 'table' || t.type === 'virtual' || t.type === 'shadow'),
  )
  const tables: TableStats[] = listed.map(({ name, type }) => {
    let rows: number | null
    try {
      rows = (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${quote(name)}`).get() as { n: number }).n
    } catch {
      rows = null
    }
    const indexed =
      type === 'table'
        ? (
            sqlite.prepare('SELECT origin FROM pragma_index_list(?)').all(name) as {
              origin: string
            }[]
          ).some((i) => i.origin !== 'pk')
        : null
    return {
      name,
      owner: ownerOf(name, prefixes),
      kind: type,
      rows,
      bytes: bytes === null ? null : (bytes.get(name) ?? 0),
      indexed,
    }
  })

  const byOwner = new Map<string, OwnerStats>()
  for (const t of tables) {
    const o = byOwner.get(t.owner) ?? {
      owner: t.owner,
      tables: 0,
      rows: 0,
      bytes: bytes === null ? null : 0,
    }
    o.tables++
    // A shadow table's rows are its virtual table's index, not more rows.
    if (t.kind !== 'shadow') o.rows += t.rows ?? 0
    if (o.bytes !== null) o.bytes += t.bytes ?? 0
    byOwner.set(t.owner, o)
  }
  const owners = [...byOwner.values()].sort(
    (a, b) => (b.bytes ?? 0) - (a.bytes ?? 0) || b.rows - a.rows || a.owner.localeCompare(b.owner),
  )
  return {
    fileBytes,
    walBytes,
    pageSize,
    pages,
    freePages,
    sizeBytes: Math.max(pages * pageSize, fileBytes),
    quickCheck,
    bytesKnown: bytes !== null,
    tables,
    owners,
  }
}

/** Bytes as the doctor prints them: decimal megabytes, one place. */
export const mb = (bytes: number): string => `${(bytes / 1e6).toFixed(1)} MB`

/** "1 row", "2,000 rows". */
const counted = (n: number, word: string): string =>
  `${n.toLocaleString('en')} ${word}${n === 1 ? '' : 's'}`

export const quickCheckOk = (answer: readonly string[]): boolean =>
  answer.length === 1 && answer[0] === 'ok'

/** Plain tables past the row limit with no index besides their key. */
export const unindexedTables = (stats: DbStats): TableStats[] =>
  stats.tables.filter(
    (t) => t.kind === 'table' && t.indexed === false && (t.rows ?? 0) > LIMITS.unindexedRows,
  )

/** The doctor's line: the level and what it says. Fails only when quick_check finds a problem. */
export function judgeDbStats(stats: DbStats): { level: 'ok' | 'warn' | 'fail'; detail: string } {
  const portals = stats.owners.filter((o) => o.owner !== CORE_OWNER)
  const largest = portals[0]
  const size = `${mb(stats.sizeBytes)}, WAL ${mb(stats.walBytes)}`
  const largestText =
    largest === undefined
      ? 'no portal tables yet'
      : `largest portal ${largest.owner}: ` +
        (largest.bytes === null
          ? counted(largest.rows, 'row')
          : `${mb(largest.bytes)} in ${counted(largest.tables, 'table')}`)
  if (!quickCheckOk(stats.quickCheck)) {
    const first = (stats.quickCheck[0] ?? 'no answer').split('\n')[0]?.slice(0, 160) ?? ''
    return {
      level: 'fail',
      detail:
        `${size}; quick_check found ${counted(stats.quickCheck.length, 'problem')}, the first: ` +
        `${first}. Restore the newest good backup (docs/backups.md, Restore)`,
    }
  }
  const warnings: string[] = []
  if (stats.sizeBytes > LIMITS.databaseBytes) warnings.push(`past ${mb(LIMITS.databaseBytes)}`)
  if (stats.walBytes > LIMITS.walBytes) {
    warnings.push(`the WAL is past ${mb(LIMITS.walBytes)}, so it isn't being merged back`)
  }
  for (const t of unindexedTables(stats)) {
    warnings.push(`${t.name} has ${counted(t.rows ?? 0, 'row')} and no index besides its key`)
  }
  if (
    stats.bytesKnown &&
    stats.sizeBytes > LIMITS.shareFloorBytes &&
    largest?.bytes != null &&
    largest.bytes > stats.sizeBytes / 2
  ) {
    warnings.push(`${largest.owner}'s tables hold more than half of it`)
  }
  return warnings.length === 0
    ? { level: 'ok', detail: `${size}; ${largestText}` }
    : { level: 'warn', detail: `${size}; ${warnings.join('; ')}` }
}

/** `cli db stats`: one line per portal (and core), largest first, then the totals. */
export function formatDbStats(stats: DbStats): string[] {
  const rows = (n: number) => counted(n, 'row')
  const tables = (n: number) => `${String(n).padStart(3)} ${n === 1 ? 'table ' : 'tables'}`
  const size = (n: number | null) => (n === null ? '' : `  ${mb(n)}`)
  const width = Math.max(5, ...stats.owners.map((o) => o.owner.length))
  const lines = stats.owners.map(
    (o) =>
      `${o.owner.padEnd(width)}  ${tables(o.tables)}  ${rows(o.rows).padStart(14)}${size(o.bytes)}`,
  )
  const total = stats.owners.reduce(
    (t, o) => ({ tables: t.tables + o.tables, rows: t.rows + o.rows }),
    { tables: 0, rows: 0 },
  )
  lines.push(
    `${'Total'.padEnd(width)}  ${tables(total.tables)}  ` +
      `${rows(total.rows).padStart(14)}  ${mb(stats.sizeBytes)}`,
  )
  lines.push(
    '',
    `File ${mb(stats.fileBytes)}, WAL ${mb(stats.walBytes)}, ${String(stats.pages)} pages of ` +
      `${String(stats.pageSize)} bytes, ${String(stats.freePages)} free.`,
    quickCheckOk(stats.quickCheck)
      ? 'quick_check: ok.'
      : `quick_check: ${counted(stats.quickCheck.length, 'problem')}; run "cli doctor".`,
  )
  if (!stats.bytesKnown)
    lines.push("This SQLite has no dbstat table, so sizes per portal aren't known.")
  for (const t of unindexedTables(stats)) {
    lines.push(`${t.name}: ${rows(t.rows ?? 0)} and no index besides its key.`)
  }
  return lines
}

/** Reads the home's database, safe while core runs. */
export function dbStatsCommand(config: Config): Promise<DbStats> {
  return withDatabase(config, (db) => dbStats(db, { file: resolvePaths(config.home).db }))
}
