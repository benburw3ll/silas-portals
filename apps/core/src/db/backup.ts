// Plain database copies in the data home's backups folder, with node:sqlite's backup() and their
// retention. Since ADR-0021 only `cli install` makes them (kind "install"), and core's start when the
// master key isn't in place yet; every other backup is an encrypted snapshot (src/backup/). Older
// daily, weekly and premigrate copies go once they are 30 days old and a verified snapshot is newer
// than them (#1151). They never leave the data home.
import { existsSync } from 'node:fs'
import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { readStatus } from '../backup/settings.ts'
import type { Db } from './client.ts'
import { copyDatabase } from './copy.ts'

/** "install" is taken by `cli install` before it swaps the app's folder (ops/install.ts). */
export const BACKUP_KINDS = ['daily', 'weekly', 'premigrate', 'install', 'manual'] as const
export type BackupKind = (typeof BACKUP_KINDS)[number]

/** How many of each kind to keep; manual backups are never pruned. */
export const RETENTION: Readonly<Record<Exclude<BackupKind, 'manual'>, number>> = {
  daily: 7,
  weekly: 4,
  premigrate: 5,
  install: 5,
}

/**
 * The kinds an encrypted snapshot replaced (ADR-0021; premigrate is still made plain when the key
 * isn't in place): a copy older than this goes once a verified snapshot is newer, whatever the count.
 */
export const PLAIN_MAX_AGE_MS = 30 * 24 * 60 * 60_000
const AGED: ReadonlySet<BackupKind> = new Set(['daily', 'weekly', 'premigrate'])

/** Every backup's name starts with this; ops/legacy-home.ts renames older ones to it. */
export const BACKUP_PREFIX = 'silas-portals-'

const NAME = new RegExp(`^${BACKUP_PREFIX}(\\d{8}T\\d{6}Z)-(${BACKUP_KINDS.join('|')})\\.db$`)
/** A SQLite side file: `<name>.db-shm` or `<name>.db-wal`. */
const SIDE_FILE = /^(.+\.db)-(shm|wal)$/

/** 2026-11-02T07:37:16.123Z -> 20261102T073716Z: sortable, and safe in Windows file names. */
const stamp = (d: Date): string =>
  d
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '')

/** 20261102T073716Z -> its time in milliseconds. */
const timeOf = (s: string): number =>
  Date.parse(
    `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}Z`,
  )

export const backupFileName = (kind: BackupKind, at: Date): string =>
  `${BACKUP_PREFIX}${stamp(at)}-${kind}.db`

export async function backupDatabase(
  sqlite: DatabaseSync,
  dir: string,
  kind: BackupKind,
  at: Date = new Date(),
): Promise<string> {
  const file = join(dir, backupFileName(kind, at))
  await copyDatabase(sqlite, file)
  return file
}

export interface BackupFile {
  name: string
  kind: BackupKind
  stamp: string
}

export function parseBackupName(name: string): BackupFile | null {
  const m = NAME.exec(name)
  const [, at, kind] = m ?? []
  return at !== undefined && kind !== undefined
    ? { name, stamp: at, kind: kind as BackupKind }
    : null
}

export interface PruneInput {
  /** When the newest verified sealed snapshot was made; null when there is none. */
  snapshotAt: Date | null
  now: Date
}

/**
 * File names to delete from the backups folder. A plain copy goes only when a verified snapshot
 * is newer than it, and then when its kind has more than RETENTION[kind] newer copies, or when it
 * is a daily, weekly or premigrate copy over 30 days old. A manual copy never goes, nor an
 * install copy among the newest 5. A `-shm` or `-wal` file whose `.db` is gone goes too.
 */
export function planPrune(names: readonly string[], input: PruneInput): string[] {
  const snapshot = input.snapshotAt?.getTime() ?? null
  const now = input.now.getTime()
  const byKind = new Map<Exclude<BackupKind, 'manual'>, BackupFile[]>()
  for (const f of names.map(parseBackupName)) {
    if (f && f.kind !== 'manual') byKind.set(f.kind, [...(byKind.get(f.kind) ?? []), f])
  }
  const doomed: string[] = []
  for (const [kind, files] of byKind) {
    files
      .sort((a, b) => b.stamp.localeCompare(a.stamp))
      .forEach((f, newer) => {
        const at = timeOf(f.stamp)
        if (snapshot === null || !(at < snapshot)) return
        const pastCount = newer >= RETENTION[kind]
        const old = AGED.has(kind) && now - at > PLAIN_MAX_AGE_MS
        if (pastCount || old) doomed.push(f.name)
      })
  }
  const present = new Set(names)
  for (const name of names) {
    const db = SIDE_FILE.exec(name)?.[1]
    if (db !== undefined && !present.has(db)) doomed.push(name)
  }
  return doomed
}

/**
 * When the newest snapshot that was made and read back (the backup status's last good one, ADR-0021)
 * was made, while its file is still there; null otherwise, so nothing plain goes.
 */
export async function verifiedSnapshotAt(db: Db): Promise<Date | null> {
  const { last, lastFolder } = await readStatus(db)
  let newest: number | null = null
  for (const s of [last, lastFolder]) {
    if (s === null || !existsSync(join(s.dir, s.name))) continue
    const at = Date.parse(s.at)
    if (Number.isFinite(at) && (newest === null || at > newest)) newest = at
  }
  return newest === null ? null : new Date(newest)
}

export async function pruneBackups(
  dir: string,
  snapshotAt: Date | null,
  now: Date = new Date(),
): Promise<string[]> {
  const doomed = planPrune(await readdir(dir), { snapshotAt, now })
  for (const name of doomed) await rm(join(dir, name), { force: true })
  return doomed
}

export interface PlainCopies {
  /** The plain `.db` copies in the folder, and their size. */
  count: number
  bytes: number
  /** Those of kind "manual", which nothing removes. */
  manual: number
  manualBytes: number
}

/** What the backups folder holds in plain copies, for the doctor. Read-only. */
export async function plainCopies(dir: string): Promise<PlainCopies> {
  const out: PlainCopies = { count: 0, bytes: 0, manual: 0, manualBytes: 0 }
  const names = await readdir(dir).catch(() => [])
  for (const f of names.map(parseBackupName)) {
    if (f === null) continue
    const size = await stat(join(dir, f.name)).then(
      (s) => s.size,
      () => null,
    )
    if (size === null) continue
    out.count++
    out.bytes += size
    if (f.kind === 'manual') {
      out.manual++
      out.manualBytes += size
    }
  }
  return out
}
