// `cli backup restore` (ADR-0021): puts a snapshot back, onto this home or a fresh one on another
// machine, with core stopped (the home's lock is held throughout).
//
//   1. The snapshot is staged in the data home and checked as `backup verify` does. A portal file
//      missing from its folder may come from the home's own files when its bytes match its id.
//      Anything missing then refuses the restore unless the owner allows it (`--partial`).
//   2. A home that has data is refused unless the owner says to replace it. Then a `prerestore`
//      snapshot of what is there is made in the data home first, under its own key, and read back.
//   3. The staged database loses the rows that name places on the old machine: the backup folder
//      and the export folders. The owner sets them again.
//   4. The swap: a marker file first; the backup's key becomes the home's master key (the old one
//      kept under its key id); the old database (with its write-ahead files) and portal files are
//      moved aside; the staged ones moved in; the marker removed last. Core and the command line
//      refuse a home with the marker, and running restore again finishes the swap.
// A restore that fails before the marker changes nothing in the home.
import { blobExtension } from '@silas/sdk'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, open, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { openDatabase } from '../db/client.ts'
import type { MigrationSource } from '../db/migrate.ts'
import { lockHome } from '../home-lock.ts'
import type { Paths } from '../paths.ts'
import { open as openSecret } from '../secrets/crypto.ts'
import {
  blobFileName,
  exists,
  fileChunks,
  keyIdOf,
  readHeader,
  renameRetrying,
  WrongKeyError,
} from './format.ts'
import type { KeyStore } from './keys.ts'
import { LOCAL_SETTINGS } from './db-check.ts'
import { workDirOf } from './run.ts'
import {
  BLOBS_DIR,
  checkBlobFile,
  listHomeBlobs,
  makeSnapshot,
  type Manifest,
  type ManifestBlob,
} from './snapshot.ts'
import { SnapshotRefusedError, stageSnapshot } from './stage.ts'

const Marker = z.object({
  staging: z.string().regex(/^restore-[0-9TZ]+$/),
  keyId: z.string().regex(/^[0-9a-f]{16}$/),
})
type Marker = z.output<typeof Marker>

/** Written by core as it runs; a home with rows only here has no data of the owner's yet. */
const BOOKKEEPING = new Set([
  '_migrations',
  'jobs',
  'settings',
  'tokens',
  'telegram_updates',
  'layout_positions',
  'layout_locks',
  'confirms',
  'alerts',
  'daily_summary',
])

/** What the home holds that a restore would replace: empty for a fresh home. */
export async function homeData(paths: Pick<Paths, 'db' | 'blobs'>): Promise<string[]> {
  const found: string[] = []
  const blobs = await listHomeBlobs(paths.blobs)
  if (blobs.length > 0) found.push(`${String(blobs.length)} portal files`)
  if (!(await exists(paths.db))) return found
  // Read-write: a read-only connection can't open a WAL database whose -shm file is gone.
  let db: DatabaseSync
  try {
    db = new DatabaseSync(paths.db)
  } catch (err) {
    found.push(
      `a database that can't be read (${err instanceof Error ? err.message : String(err)})`,
    )
    return found
  }
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((r) => String(r.name))
    for (const table of tables) {
      if (BOOKKEEPING.has(table)) continue
      const row = db.prepare(`SELECT 1 FROM "${table.replaceAll('"', '""')}" LIMIT 1`).get()
      if (row !== undefined) found.push(`rows in ${table}`)
    }
    if (
      tables.includes('settings') &&
      db.prepare("SELECT 1 FROM settings WHERE owner = 'core' AND key = 'profile'").get() !==
        undefined
    ) {
      found.push('a saved owner profile')
    }
  } catch (err) {
    found.push(
      `a database that can't be read (${err instanceof Error ? err.message : String(err)})`,
    )
  } finally {
    db.close()
  }
  return found
}

export interface RestoreInput {
  paths: Paths
  /** The snapshot file. Null only to finish an interrupted restore. */
  file: string | null
  keys: KeyStore
  /** Asked only when neither the home's key nor a kept one opens the snapshot. */
  typedKey: () => Promise<Buffer | null>
  replace: boolean
  partial: boolean
  migrations: readonly MigrationSource[]
  now?: () => Date
  /** Tests stop the swap after a step, as a crash would. */
  interrupt?: (step: 'keys' | 'aside') => void
}

export interface RestoreReport {
  /** Null when this run only finished an interrupted swap. */
  manifest: Manifest | null
  secrets: number
  blobs: number
  /** Left out (`--partial`): listed, but in neither the folder nor the home. */
  leftOut: ManifestBlob[]
  /** The prerestore snapshot of what the home held, in its backups folder. */
  safety: string | null
  /** The home's previous key, now kept under this id. */
  previousKeyId: string | null
  /** The folder in the data home holding the replaced files as they were, until deleted. */
  replaced: string | null
}

export class RestoreError extends Error {
  override name = 'RestoreError'
}

/** The swap is done, but a check after it failed: the data is restored. */
export class AfterSwapError extends RestoreError {
  override name = 'AfterSwapError'
}

/** The home's database can't be opened, so no safety snapshot of it can be made. */
class UnreadableHomeError extends Error {
  override name = 'UnreadableHomeError'
}

async function writeMarker(paths: Paths, marker: Marker): Promise<void> {
  const tmp = `${paths.restoreMarker}.tmp`
  const fh = await open(tmp, 'w')
  try {
    await fh.writeFile(JSON.stringify(marker))
    await fh.sync()
  } finally {
    await fh.close()
  }
  await renameRetrying(tmp, paths.restoreMarker)
}

const stampOf = (d: Date) =>
  d
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '')

/** Restores, or finishes an interrupted restore. Holds the home's lock: core must be stopped. */
export async function restore(input: RestoreInput): Promise<RestoreReport> {
  const { paths } = input
  const lock = await lockHome(paths)
  try {
    const marker = await readMarker(paths)
    if (marker !== null) {
      const replaced = await finishSwap(paths, marker, input)
      return {
        replaced,
        manifest: null,
        secrets: 0,
        blobs: 0,
        leftOut: [],
        safety: null,
        previousKeyId: null,
      }
    }
    if (input.file === null) throw new RestoreError('There is no interrupted restore to finish.')
    return await restoreNew(input, input.file)
  } finally {
    lock.release()
  }
}

async function readMarker(paths: Paths): Promise<Marker | null> {
  let text: string
  try {
    text = await readFile(paths.restoreMarker, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    value = null
  }
  const parsed = Marker.safeParse(value)
  if (!parsed.success) {
    throw new RestoreError(
      `${paths.restoreMarker} is damaged, so the interrupted restore can't be finished by itself. ` +
        'Look in backups\\.work\\ for its restore-<time> folder: if the database is still there, ' +
        'move it and its blobs folder into the data home by hand; then delete restore.json.',
    )
  }
  return parsed.data
}

async function restoreNew(input: RestoreInput, file: string): Promise<RestoreReport> {
  const { paths, keys } = input
  const header = await readHeader(file)
  let key = await keys.byId(header.keyId)
  if (key === null) {
    key = await input.typedKey()
    if (key === null || keyIdOf(key) !== header.keyId) throw new WrongKeyError(header.keyId)
  }

  const found = await homeData(paths)
  if (found.length > 0 && !input.replace) {
    throw new RestoreError(
      `This home already has data (${found.join(', ')}). To replace it, run the restore again ` +
        'with --replace: it first makes a snapshot of what is here.',
    )
  }

  const now = (input.now ?? (() => new Date()))()
  const name = `restore-${stampOf(now)}`
  const staging = join(workDirOf(paths), name)
  await mkdir(workDirOf(paths), { recursive: true })
  await rm(staging, { recursive: true, force: true })
  const staged = await stageSnapshot({
    file,
    keys: [key],
    stagingDir: staging,
    migrations: input.migrations,
    writeBlobs: true,
  }).catch(async (err: unknown) => {
    await rm(staging, { recursive: true, force: true })
    throw err
  })
  try {
    // Always a folder to swap in, so a replaced home never keeps its old portal files.
    await mkdir(join(staging, 'blobs'), { recursive: true })
    // A listed file the folder lacks, or that didn't check, may be in the home already: the same
    // id is the same bytes, proven by hashing them.
    const leftOut: ManifestBlob[] = []
    let fromHome = 0
    for (const b of [...staged.missing, ...staged.bad]) {
      const own = join(paths.blobs, b.plugin, `${b.id}.${blobExtension(b.type)}`)
      const hash = createHash('sha256')
      const ok =
        (await exists(own)) &&
        (await (async () => {
          for await (const data of fileChunks(own)) hash.update(data)
          return hash.digest('hex') === b.id
        })())
      if (!ok) {
        leftOut.push(b)
        continue
      }
      const target = join(staging, 'blobs', b.plugin, `${b.id}.${blobExtension(b.type)}`)
      await mkdir(join(staging, 'blobs', b.plugin), { recursive: true })
      await copyFile(own, target)
      fromHome++
    }
    if (leftOut.length > 0 && !input.partial) {
      throw new SnapshotRefusedError(
        `${String(leftOut.length)} of its ${String(staged.manifest.blobs.length)} portal files ` +
          "are missing or don't check, here and in its folder; --partial restores without them",
      )
    }

    clearLocalRows(staged.db)

    let safety: string | null = null
    let previousKeyId: string | null = null
    const current = await keys.current()
    if (current !== null && keyIdOf(current) !== header.keyId) previousKeyId = keyIdOf(current)
    if (found.length > 0) {
      // What is here, sealed under its own key, read back before anything is touched.
      const own = current ?? key
      await keys.keep(own)
      await mkdir(paths.backups, { recursive: true })
      const unreadable = found.some((f) => f.startsWith("a database that can't be read"))
      const db = unreadable ? null : openDatabase(paths.db)
      try {
        if (db === null) throw new UnreadableHomeError()
        const made = await makeSnapshot({
          sqlite: db.sqlite,
          blobsDir: paths.blobs,
          workDir: join(paths.backups, '.work'),
          dest: paths.backups,
          key: own,
          kind: 'prerestore',
          now: () => new Date(),
          copyBlobs: true,
        })
        if (!made.made || !made.whole) throw new RestoreError("The safety snapshot isn't whole.")
        // Every file it lists read back and matched to its id, not only its size: the home's
        // files are moved aside next.
        for (const b of made.manifest.blobs) {
          const copy = join(paths.backups, BLOBS_DIR, blobFileName(own, b.plugin, b.id))
          if ((await checkBlobFile(copy, [own], b.id).catch(() => null)) === null) {
            throw new RestoreError(
              `The safety snapshot's copy of a portal file doesn't check (${b.plugin} ${b.id.slice(0, 12)}). ` +
                'Nothing was restored; delete that copy in backups\\blobs\\ and run the restore again.',
            )
          }
        }
        safety = made.name
      } catch (err) {
        // A home database too damaged to copy: its files are kept as they are, in the replaced
        // folder, instead of a snapshot of them.
        if (!(err instanceof UnreadableHomeError)) throw err
      } finally {
        db?.close()
      }
      if (safety !== null && !(await exists(join(paths.backups, safety)))) {
        throw new RestoreError('The safety snapshot is missing after it was written.')
      }
    }

    // The backup's key is kept under its id before the marker, so finishing never needs it typed.
    await keys.keep(key)
    await writeMarker(paths, { staging: name, keyId: header.keyId })
    const replaced = await finishSwap(paths, { staging: name, keyId: header.keyId }, input)
    const secrets = await proveSecrets(paths, keys).catch((err: unknown) => {
      if (err instanceof AfterSwapError) throw err
      const why = err instanceof Error ? err.message : String(err)
      throw new AfterSwapError(`a stored secret doesn't open with the home's key: ${why}`)
    })
    return {
      manifest: staged.manifest,
      secrets,
      blobs: staged.blobs + fromHome,
      leftOut,
      safety,
      previousKeyId,
      replaced,
    }
  } catch (err) {
    if (!(await exists(paths.restoreMarker))) await rm(staging, { recursive: true, force: true })
    throw err
  }
}

/** The rows that name places on the old machine, cleared in the staged database (ADR-0021). */
function clearLocalRows(file: string): void {
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA secure_delete = ON')
    const del = db.prepare('DELETE FROM settings WHERE owner = ? AND key = ?')
    for (const row of LOCAL_SETTINGS) del.run(row.owner, row.key)
    db.prepare(
      "UPDATE settings SET value = json_set(value, '$.exportFolders', json('null')) " +
        "WHERE owner = 'core' AND key = 'profile' AND json_valid(value)",
    ).run()
  } finally {
    db.close()
  }
}

/** Every stored secret opens with the home's key as it now is: the proof that they came back. */
async function proveSecrets(paths: Paths, keys: KeyStore): Promise<number> {
  const key = await keys.current()
  if (key === null) throw new AfterSwapError('the home has no master key after the restore')
  const db = openDatabase(paths.db)
  try {
    const rows = db.sqlite.prepare('SELECT name, nonce, ciphertext FROM secrets').all()
    for (const row of rows) {
      openSecret(key, String(row.name), {
        nonce: Buffer.from(row.nonce as Uint8Array),
        ciphertext: Buffer.from(row.ciphertext as Uint8Array),
      })
    }
    return rows.length
  } finally {
    db.close()
  }
}

const SIDECARS = ['-wal', '-shm', '-journal'] as const

/** The swap after the marker. Every step checks where it stands, so running it again finishes. */
async function finishSwap(
  paths: Paths,
  marker: Marker,
  input: RestoreInput,
): Promise<string | null> {
  const staging = join(workDirOf(paths), marker.staging)
  const old = join(staging, 'old')
  let key = await input.keys.byId(marker.keyId)
  if (key === null) {
    // The keyring lost it since the marker was written: the recovery key finishes the swap.
    const typed = await input.typedKey()
    if (typed === null || keyIdOf(typed) !== marker.keyId) {
      throw new RestoreError(
        `Finishing needs the recovery key with key id ${marker.keyId}, which isn't in the keyring.`,
      )
    }
    await input.keys.keep(typed)
    key = typed
  }
  await input.keys.makeCurrent(key)
  input.interrupt?.('keys')

  await mkdir(old, { recursive: true })
  const stagedDb = join(staging, 'silas-portals.db')
  if (await exists(stagedDb)) {
    for (const suffix of ['', ...SIDECARS]) {
      const file = `${paths.db}${suffix}`
      if (await exists(file)) await renameRetrying(file, join(old, `silas-portals.db${suffix}`))
    }
    input.interrupt?.('aside')
    await renameRetrying(stagedDb, paths.db)
  }
  const stagedBlobs = join(staging, 'blobs')
  if (await exists(stagedBlobs)) {
    if (await exists(paths.blobs)) {
      const aside = (await exists(join(old, 'blobs')))
        ? join(old, `blobs-${String(Date.now())}`)
        : join(old, 'blobs')
      await renameRetrying(paths.blobs, aside)
    }
    await renameRetrying(stagedBlobs, paths.blobs)
  }
  await mkdir(paths.blobs, { recursive: true })
  // The replaced files are kept as they were, beside the safety snapshot, until the owner deletes
  // them: a restore never deletes the only copy of anything. A fresh home's left nothing.
  const replaced = join(paths.home, `${marker.staging}-replaced`)
  let kept: string | null = null
  if ((await exists(old)) && (await readdir(old)).length > 0) {
    if (!(await exists(replaced))) await renameRetrying(old, replaced)
    kept = replaced
  } else if (await exists(replaced)) kept = replaced
  await rm(staging, { recursive: true, force: true })
  await rm(paths.restoreMarker, { force: true })
  return kept
}

/** Core and the command line refuse a home whose restore was interrupted. */
export const RESTORE_INTERRUPTED =
  'A restore of this data home was interrupted. Run "cli backup restore --finish" to finish it.'
