// Plain database copies in the data home's backups folder, with node:sqlite's backup() and their
// retention. Since ADR-0021 only `cli install` makes them (kind "install"), and core's start when the
// master key isn't in place yet; every other backup is an encrypted snapshot (src/backup/). Older
// daily and weekly copies stay until pruned here. They never leave the data home.
import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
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

/** Every backup's name starts with this; ops/legacy-home.ts renames older ones to it. */
export const BACKUP_PREFIX = 'silas-portals-'

const NAME = new RegExp(`^${BACKUP_PREFIX}(\\d{8}T\\d{6}Z)-(${BACKUP_KINDS.join('|')})\\.db$`)

/** 2026-11-02T07:37:16.123Z -> 20261102T073716Z: sortable, and safe in Windows file names. */
const stamp = (d: Date): string =>
  d
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '')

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

/** File names to delete so each kind keeps only its newest RETENTION[kind] copies. */
export function planPrune(names: readonly string[]): string[] {
  const byKind = new Map<BackupKind, BackupFile[]>()
  for (const f of names.map(parseBackupName)) {
    if (f && f.kind !== 'manual') byKind.set(f.kind, [...(byKind.get(f.kind) ?? []), f])
  }
  return [...byKind].flatMap(([kind, files]) =>
    files
      .sort((a, b) => b.stamp.localeCompare(a.stamp))
      .slice(RETENTION[kind as Exclude<BackupKind, 'manual'>])
      .map((f) => f.name),
  )
}

export async function pruneBackups(dir: string): Promise<string[]> {
  const doomed = planPrune(await readdir(dir))
  for (const name of doomed) await rm(join(dir, name), { force: true })
  return doomed
}
