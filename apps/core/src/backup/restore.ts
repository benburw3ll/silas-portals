// `cli backup restore` (ADR-0021): puts a snapshot back, onto this home or a fresh one on another
// machine, with core stopped (the home's lock is held throughout).
//
//   1. The snapshot is staged in the data home and checked as `backup verify` does. A portal file
//      missing from its folder may come from the home's own files when its bytes match its id.
//      Anything missing then refuses the restore unless the owner allows it (`--partial`).
//   2. A home that has the owner's data (homeData) is refused unless the owner says to replace it.
//      Then a `prerestore` snapshot of what is there is made in the data home first, under its own
//      key, and read back; a damaged database gets none, and its files are kept by the swap.
//   3. The staged database loses the rows that name places on the old machine: the backup folder
//      and the export folders. The owner sets them again.
//   4. The swap: a marker file first; the backup's key becomes the home's master key (the old one
//      kept under its key id); the old database (with its write-ahead files) and portal files are
//      moved aside; the staged ones moved in; the marker removed last. Core and the command line
//      refuse a home with the marker, and running restore again finishes the swap, once it has
//      proven the swap can be finished. After the swap, every stored secret is opened with the
//      home's key as it now is.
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

// "Has data" (#272) means the owner's data: what only the owner's use creates. A home that core
// has started once (the new-machine case) has none, and needs no --replace. The rule:
//   - counted: portal files; stored secrets; settings rows, except the ones core and the portals
//     write by themselves (MACHINE_SETTINGS); and rows in any other table, the portals' included;
//   - not counted: the tables core writes as it runs (BOOKKEEPING), and a portal's `<id>_state`
//     table, the one row of status it keeps by itself (such as its connection) from its first start;
//   - a damaged database (won't open, isn't a database, fails integrity_check) always counts.
// Whatever is counted or not, a replaced database is never deleted: the swap keeps it as files.
const BOOKKEEPING = new Set([
  '_migrations',
  'jobs',
  'tokens',
  'telegram_updates',
  'layout_positions',
  'layout_locks',
  'confirms',
  'alerts',
  'daily_summary',
  'call_audit',
])

/** Settings rows core or a portal writes by itself; every other settings row is the owner's. */
const MACHINE_SETTINGS = new Set([
  'core/alive',
  'core/build',
  'core/key.id',
  'core/backup.status',
  'core/recovery-key.exported',
  'telegram/menu',
  'alerts/outbox',
])

export interface HomeData {
  /** What the home holds of the owner's, that a restore would replace: empty for a fresh home. */
  found: string[]
  /** Why its database counts as damaged; null when it is sound, or there is none. */
  damaged: string | null
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

/**
 * What the home holds. The database is opened with no pragmas (nothing written to it) and must
 * pass `PRAGMA integrity_check`: the full check, not quick_check, since the safety snapshot's copy
 * must pass the full one, and a database that fails it can't be copied into a snapshot.
 */
export async function homeData(paths: Pick<Paths, 'db' | 'blobs'>): Promise<HomeData> {
  const found: string[] = []
  const blobs = await listHomeBlobs(paths.blobs)
  if (blobs.length > 0) found.push(`${String(blobs.length)} portal files`)
  if (!(await exists(paths.db))) return { found, damaged: null }
  let db: DatabaseSync | null = null
  try {
    // Read-write: a read-only connection can't open a WAL database whose -shm file is gone.
    db = new DatabaseSync(paths.db)
    const check = db
      .prepare('PRAGMA integrity_check')
      .all()
      .map((r) => String(Object.values(r)[0]))
    if (check.length !== 1 || check[0] !== 'ok') {
      // One row of many lines, or many rows: the first of them is enough to say why.
      const first = check.join('\n').split('\n').slice(0, 2).join(' ').slice(0, 200)
      throw new Error(`it fails integrity_check: ${first}`)
    }
    found.push(...ownersRows(db))
    return { found, damaged: null }
  } catch (err) {
    const why = message(err)
    found.push(`a damaged database (${why})`)
    return { found, damaged: why }
  } finally {
    db?.close()
  }
}

function ownersRows(db: DatabaseSync): string[] {
  const found: string[] = []
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((r) => String(r.name))
  for (const table of tables) {
    if (BOOKKEEPING.has(table) || table.endsWith('_state')) continue
    if (table === 'settings') {
      const owners = db
        .prepare('SELECT owner, key FROM settings')
        .all()
        .map((r) => `${String(r.owner)}/${String(r.key)}`)
        .filter((name) => !MACHINE_SETTINGS.has(name))
      if (owners.includes('core/profile')) found.push('a saved owner profile')
      const rest = owners.filter((name) => name !== 'core/profile')
      if (rest.length > 0) found.push(`settings (${rest.slice(0, 3).join(', ')})`)
      continue
    }
    const row = db.prepare(`SELECT 1 FROM "${table.replaceAll('"', '""')}" LIMIT 1`).get()
    if (row !== undefined) found.push(`rows in ${table}`)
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

/** An interrupted swap that can't be finished as it stands; nothing was changed. */
export class FinishRefusedError extends RestoreError {
  override name = 'FinishRefusedError'
}

/** The swap is done, but a check after it failed: the data is restored. */
export class AfterSwapError extends RestoreError {
  override name = 'AfterSwapError'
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
      // Finishing is proven, never assumed (#272): the swap must still have its database to move
      // in, or the home's must already be the restored one. Otherwise nothing is changed.
      const key = await markerKey(marker, input)
      await checkFinishable(paths, marker, key)
      const replaced = await finishSwap(paths, marker, key, input)
      const secrets = await provenSecrets(paths, input.keys)
      return {
        replaced,
        manifest: null,
        secrets,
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

  const home = await homeData(paths)
  const found = home.found
  if (found.length > 0 && !input.replace) {
    throw new RestoreError(
      `This home already has data (${found.join(', ')}). To replace it, run the restore again ` +
        'with --replace: ' +
        (home.damaged === null
          ? 'it first makes a snapshot of what is here.'
          : "its damaged database can't be copied, so its files are kept as they are."),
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
    // What is here, sealed under its own key, read back before anything is touched. A damaged
    // database (or blobs with no database) gets no snapshot: its files are kept as they are, in
    // the replaced folder, by the swap.
    if (found.length > 0 && home.damaged === null && (await exists(paths.db))) {
      const own = current ?? key
      await keys.keep(own)
      await mkdir(paths.backups, { recursive: true })
      const db = openDatabase(paths.db)
      try {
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
        if (err instanceof RestoreError) throw err
        throw new RestoreError(`The safety snapshot of what is here failed: ${message(err)}`)
      } finally {
        db.close()
      }
      if (safety !== null && !(await exists(join(paths.backups, safety)))) {
        throw new RestoreError('The safety snapshot is missing after it was written.')
      }
    }

    // The backup's key is kept under its id before the marker, so finishing never needs it typed.
    await keys.keep(key)
    await writeMarker(paths, { staging: name, keyId: header.keyId })
    const replaced = await finishSwap(paths, { staging: name, keyId: header.keyId }, key, input)
    const secrets = await provenSecrets(paths, keys)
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

/**
 * Every stored secret, opened with `key`: their number, or why not. A database with none says
 * whose it is by the key id core recorded in it at its last start.
 */
function whoseDatabase(
  file: string,
  key: Buffer,
): { ok: true; secrets: number } | { ok: false; why: string } {
  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(file)
    const has = (name: string) =>
      db?.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
      undefined
    const rows = has('secrets')
      ? db.prepare('SELECT name, nonce, ciphertext FROM secrets').all()
      : []
    for (const row of rows) {
      try {
        openSecret(key, String(row.name), {
          nonce: Buffer.from(row.nonce as Uint8Array),
          ciphertext: Buffer.from(row.ciphertext as Uint8Array),
        })
      } catch {
        return {
          ok: false,
          why: `its stored secrets don't open with key id ${keyIdOf(key)}`,
        }
      }
    }
    if (rows.length > 0) return { ok: true, secrets: rows.length }
    const recorded = has('settings')
      ? db.prepare("SELECT value FROM settings WHERE owner = 'core' AND key = 'key.id'").get()
      : undefined
    const id = recorded === undefined ? null : (JSON.parse(String(recorded.value)) as unknown)
    if (id === keyIdOf(key)) return { ok: true, secrets: 0 }
    return {
      ok: false,
      why:
        typeof id === 'string'
          ? `it was made under key id ${id}, not ${keyIdOf(key)}`
          : 'it has no stored secret and no recorded key id that could prove whose it is',
    }
  } catch (err) {
    return { ok: false, why: `it can't be read (${message(err)})` }
  } finally {
    db?.close()
  }
}

/** After the swap: every stored secret opens with the home's key as it now is. */
async function provenSecrets(paths: Paths, keys: KeyStore): Promise<number> {
  const key = await keys.current().catch((err: unknown) => {
    throw new AfterSwapError(`the home's key can't be read back: ${message(err)}`)
  })
  if (key === null) throw new AfterSwapError('the home has no master key after the restore')
  const proof = whoseDatabase(paths.db, key)
  if (!proof.ok) throw new AfterSwapError(`the restored database doesn't check: ${proof.why}`)
  return proof.secrets
}

/** The key a marker names: from the keyring, or the recovery key when the keyring lost it. */
async function markerKey(marker: Marker, input: RestoreInput): Promise<Buffer> {
  const key = await input.keys.byId(marker.keyId)
  if (key !== null) return key
  const typed = await input.typedKey()
  if (typed === null || keyIdOf(typed) !== marker.keyId) {
    throw new RestoreError(
      `Finishing needs the recovery key with key id ${marker.keyId}, which isn't in the keyring.`,
    )
  }
  return typed
}

/**
 * A swap can be finished when its staged database is still there to move in, or when the home's
 * database is already the restored one (the swap stopped after moving it). Anything else, such as
 * a staging folder deleted by hand, is refused before anything changes.
 */
async function checkFinishable(paths: Paths, marker: Marker, key: Buffer): Promise<void> {
  const staging = join(workDirOf(paths), marker.staging)
  if (await exists(join(staging, 'silas-portals.db'))) return
  const why = (await exists(paths.db))
    ? (() => {
        const proof = whoseDatabase(paths.db, key)
        return proof.ok ? null : `the database here isn't the restored one: ${proof.why}`
      })()
    : 'there is no database here'
  if (why === null) return
  throw new FinishRefusedError(
    `The interrupted restore can't be finished: its staging folder backups\\.work\\${marker.staging} ` +
      `no longer holds the restored database, and ${why}. Nothing was changed, and no key is ` +
      "lost: the home's earlier key is in the keyring, as its key or under its key id. To restore, delete " +
      `${paths.restoreMarker}, then run the restore again with the snapshot and --replace.`,
  )
}

const SIDECARS = ['-wal', '-shm', '-journal'] as const

/** The swap after the marker. Every step checks where it stands, so running it again finishes. */
async function finishSwap(
  paths: Paths,
  marker: Marker,
  key: Buffer,
  input: RestoreInput,
): Promise<string | null> {
  const staging = join(workDirOf(paths), marker.staging)
  const old = join(staging, 'old')
  await input.keys.keep(key)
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
