// Stages a snapshot into a folder in the data home and checks it as a restore would (ADR-0021):
// every chunk authenticated, the database's hash against its manifest, integrity_check, not made by
// a newer app, every stored secret opened with the key, and every blob it lists read from its
// folder and hashed against its id. `cli backup verify` does this and throws the folder away; it
// is the owner's drill, and safe on real data. Paths come only from checked portal ids, blob ids
// and types, never from the file, so nothing staged can land outside the staging folder.
import { blobExtension } from '@silas/sdk'
import { createHash } from 'node:crypto'
import { mkdir, rename, rm } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DatabaseNewerError, planMigrations, type MigrationSource } from '../db/migrate.ts'
import { DB_FILE } from '../paths.ts'
import { open as openSecret, type Sealed } from '../secrets/crypto.ts'
import { checkCopy } from './db-check.ts'
import {
  BackupFormatError,
  blobFileName,
  exists,
  keyFor,
  readHeader,
  readSealed,
  WrongKeyError,
} from './format.ts'
import { BLOBS_DIR, fileSink, readSnapshot, type Manifest, type ManifestBlob } from './snapshot.ts'

/** A snapshot that can't be restored as it is, said in one line for the owner. */
export class SnapshotRefusedError extends Error {
  override name = 'SnapshotRefusedError'
}

export interface StageResult {
  manifest: Manifest
  /** The staged database. */
  db: string
  /** Stored secrets in it, every one opened with the key. */
  secrets: number
  /** Blobs read from the folder and matching their ids. */
  blobs: number
  /** Listed blobs that aren't in the folder (the snapshot isn't whole). */
  missing: ManifestBlob[]
  /** Listed blobs whose file doesn't open, or doesn't match its id: changed or swapped. */
  bad: ManifestBlob[]
}

const inside = (dir: string, path: string): boolean => resolve(path).startsWith(resolve(dir) + sep)

/**
 * Stages `file` into `stagingDir`, which must not exist yet. With `writeBlobs`, each good blob is
 * written to `<stagingDir>\blobs\<portal>\<id>.<ext>`; without, it is only checked.
 */
export async function stageSnapshot(opts: {
  file: string
  keys: readonly Buffer[]
  stagingDir: string
  migrations: readonly MigrationSource[]
  writeBlobs: boolean
  signal?: AbortSignal | undefined
}): Promise<StageResult> {
  const { file, stagingDir, signal } = opts
  const key = keyFor(await readHeader(file), opts.keys)
  await mkdir(stagingDir, { recursive: false })
  const db = join(stagingDir, DB_FILE)

  const sink = await fileSink(db)
  let manifest: Manifest
  try {
    manifest = (await readSnapshot(file, [key], { database: sink.write, signal })).manifest
  } finally {
    await sink.close()
  }

  const checked = await checkCopy(db, { prepare: false })
  if (!checked.ok) {
    throw new SnapshotRefusedError(
      `the database in it fails integrity_check: ${checked.problems.join('; ')}`,
    )
  }
  await refuseNewer(db, opts.migrations)
  const secrets = checkSecrets(db, key)

  let blobs = 0
  const missing: ManifestBlob[] = []
  const bad: ManifestBlob[] = []
  for (const b of manifest.blobs) {
    signal?.throwIfAborted()
    const source = join(dirname(file), BLOBS_DIR, blobFileName(key, b.plugin, b.id))
    if (!(await exists(source))) {
      missing.push(b)
      continue
    }
    const target = join(stagingDir, BLOBS_DIR, b.plugin, `${b.id}.${blobExtension(b.type)}`)
    if (!inside(stagingDir, target)) throw new SnapshotRefusedError('a blob path leaves the folder')
    const hash = createHash('sha256')
    const tmp = `${target}.tmp`
    try {
      if (opts.writeBlobs) await mkdir(dirname(target), { recursive: true })
      const out = opts.writeBlobs ? await fileSink(tmp) : null
      try {
        for await (const plain of readSealed(source, 'blob', [key], signal)) {
          hash.update(plain)
          await out?.write(plain)
        }
      } finally {
        await out?.close()
      }
      if (hash.digest('hex') !== b.id) throw new BackupFormatError("it doesn't match its id")
      if (opts.writeBlobs) await rename(tmp, target)
      blobs++
    } catch (err) {
      signal?.throwIfAborted()
      if (opts.writeBlobs) await rm(tmp, { force: true })
      // Only a file that doesn't authenticate, or doesn't match its id, is bad. Any other error
      // (a full disk, a busy or offline file) isn't the snapshot's fault, and stops the staging.
      if (!(err instanceof BackupFormatError) && !(err instanceof WrongKeyError)) throw err
      bad.push(b)
    }
  }
  return { manifest, db, secrets, blobs, missing, bad }
}

/** Refuses a database a newer app wrote, or one whose migrations were changed. */
function refuseNewer(db: string, sources: readonly MigrationSource[]): Promise<void> {
  const sqlite = new DatabaseSync(db)
  return planMigrations(sqlite, sources)
    .then(
      () => undefined,
      (err: unknown) => {
        if (err instanceof DatabaseNewerError) {
          throw new SnapshotRefusedError(
            'it was made by a newer version of Silas Portals: update the app first',
          )
        }
        throw new SnapshotRefusedError(err instanceof Error ? err.message : String(err))
      },
    )
    .finally(() => {
      sqlite.close()
    })
}

/** Opens every stored secret with the key, and says how many there are. */
function checkSecrets(db: string, key: Buffer): number {
  const sqlite = new DatabaseSync(db)
  try {
    const hasSecrets =
      sqlite
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'secrets'")
        .get() !== undefined
    if (!hasSecrets) return 0
    const rows = sqlite
      .prepare('SELECT name, nonce, ciphertext FROM secrets')
      .all() as unknown as (Sealed & {
      name: string
    })[]
    let unreadable = 0
    for (const row of rows) {
      try {
        openSecret(key, row.name, {
          nonce: Buffer.from(row.nonce),
          ciphertext: Buffer.from(row.ciphertext),
        })
      } catch {
        unreadable++
      }
    }
    if (unreadable > 0) {
      throw new SnapshotRefusedError(
        `${String(unreadable)} of its ${String(rows.length)} stored secrets don't open with its key`,
      )
    }
    return rows.length
  } finally {
    sqlite.close()
  }
}
