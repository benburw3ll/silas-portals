// Snapshots and blob copies in a backup folder (ADR-0021). A snapshot is one sealed file holding a
// manifest and the database; each blob is sealed once, as its own file under `blobs\`, and later
// snapshots only list it. A snapshot is whole when every blob it lists is in its folder.
//
//   <folder>\silas-portals-20261106T120700Z-hourly.snapshot
//   <folder>\blobs\<keyed hash>.blob
//
// The plaintext of a snapshot is the manifest's length (4 bytes), the manifest (JSON) and the
// database. The manifest holds no machine paths or user names: times, kinds, versions, and each
// blob's portal, id, type and size. Time and kind are always read from the manifest, never from a
// file name. Retention reads every kept snapshot's manifest first, and prunes nothing when one of
// them can't be opened; files made under another key are never touched.
import { BLOB_ID, BLOB_TYPES, blobExtension, PLUGIN_ID, type BlobType } from '@silas/sdk'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { copyDatabase } from '../db/copy.ts'
import { APP_VERSION, BUILD } from '../version.ts'
import { checkCopy } from './db-check.ts'
import {
  BackupFormatError,
  blobFileName,
  exists,
  fileChunks,
  FileExistsError,
  keyIdOf,
  readHeader,
  readSealed,
  sealedSize,
  WrongKeyError,
  writeSealed,
} from './format.ts'

export const SNAPSHOT_KINDS = [
  'hourly',
  'daily',
  'weekly',
  'premigrate',
  'manual',
  'prerestore',
] as const
export type SnapshotKind = (typeof SNAPSHOT_KINDS)[number]

/** How many of each kind a folder keeps; manual and pre-restore snapshots stay until deleted. */
export const SNAPSHOT_RETENTION: Readonly<Partial<Record<SnapshotKind, number>>> = {
  hourly: 24,
  daily: 7,
  weekly: 4,
  premigrate: 5,
}

export const SNAPSHOT_SUFFIX = '.snapshot'
export const BLOBS_DIR = 'blobs'
const NAME_PREFIX = 'silas-portals-'

/** The manifest is read before the database; anything larger than this isn't one. */
const MAX_MANIFEST_BYTES = 64 * 1024 * 1024

const ManifestBlob = z.strictObject({
  plugin: z.string().regex(PLUGIN_ID),
  id: z.string().regex(BLOB_ID),
  type: z.enum(BLOB_TYPES),
  bytes: z.int().min(0),
})
export type ManifestBlob = z.output<typeof ManifestBlob>

export const Manifest = z.strictObject({
  format: z.literal(1),
  kind: z.enum(SNAPSHOT_KINDS),
  /** When the database was copied (ISO 8601, UTC). */
  at: z.iso.datetime(),
  /** The app that made it, and its build id. */
  app: z.string(),
  build: z.string(),
  /** Each owner's newest migration ("core" or a portal id). */
  schema: z.record(z.string(), z.string()),
  database: z.strictObject({ bytes: z.int().min(0), sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
  blobs: z.array(ManifestBlob),
})
export type Manifest = z.output<typeof Manifest>

/** 2026-11-02T07:37:16.123Z -> 20261102T073716Z: sortable, and safe in Windows file names. */
const stamp = (d: Date): string =>
  d
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '')

/** A free name for a snapshot in `dir`: its time and kind, and a number if that is taken. */
async function freeName(dir: string, kind: SnapshotKind, at: Date): Promise<string> {
  for (let n = 1; ; n++) {
    const name = `${NAME_PREFIX}${stamp(at)}-${kind}${n === 1 ? '' : `-${String(n)}`}${SNAPSHOT_SUFFIX}`
    if (!(await exists(join(dir, name)))) return name
  }
}

const isSnapshotName = (name: string): boolean =>
  name.endsWith(SNAPSHOT_SUFFIX) && !name.startsWith('.')

const EXTENSIONS = new Map<string, BlobType>(BLOB_TYPES.map((t) => [blobExtension(t), t]))

export interface HomeBlob extends ManifestBlob {
  file: string
}

/** The home's blobs, by portal: `<blobs>\<portal>\<sha256>.<ext>`, skipping unfinished files. */
export async function listHomeBlobs(dir: string): Promise<HomeBlob[]> {
  const found: HomeBlob[] = []
  let portals
  try {
    portals = await readdir(dir, { withFileTypes: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return found
    throw err
  }
  for (const portal of portals) {
    if (!portal.isDirectory() || !PLUGIN_ID.test(portal.name)) continue
    for (const entry of await readdir(join(dir, portal.name), { withFileTypes: true })) {
      const m = /^([0-9a-f]{64})\.([a-z0-9]+)$/.exec(entry.name)
      const type = m?.[2] === undefined ? undefined : EXTENSIONS.get(m[2])
      if (!entry.isFile() || m?.[1] === undefined || type === undefined) continue
      const file = join(dir, portal.name, entry.name)
      // A portal may delete a file while this runs: then it simply isn't in this snapshot.
      const size = await stat(file).then(
        (s) => s.size,
        (err: unknown) => {
          if (isMissing(err)) return null
          throw err
        },
      )
      if (size !== null) found.push({ plugin: portal.name, id: m[1], type, bytes: size, file })
    }
  }
  return found.sort((a, b) => `${a.plugin}/${a.id}`.localeCompare(`${b.plugin}/${b.id}`))
}

const isMissing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'ENOENT'

/** A home blob whose bytes don't match its id: it is left out of the snapshot and reported. */
class DamagedBlobError extends Error {
  override name = 'DamagedBlobError'
}

/**
 * Whether a blob file already in the folder can be listed as it is: sealed under this key, and the
 * size its plaintext implies. Cheap, so it runs every time; a file cut short or damaged by a sync
 * client or a crash is sealed again rather than listed for good.
 */
async function usable(target: string, key: Buffer, bytes: number): Promise<boolean | null> {
  try {
    const { size } = await stat(target)
    return size === sealedSize(bytes) && (await readHeader(target)).keyId === keyIdOf(key)
  } catch (err) {
    if (isMissing(err)) return null
    if (err instanceof BackupFormatError) return false
    throw err
  }
}

/** A home blob that couldn't be read (EIO, EACCES, a lock): its run goes on without it. */
class SourceError extends Error {
  override name = 'SourceError'
  constructor(cause: unknown) {
    super('a portal file in the data home could not be read', { cause })
  }
}

/** A home blob left out of a run, or kept only as its older sealed copy; reported by the doctor. */
export interface BlobProblem {
  plugin: string
  /** The first 12 characters of its id. */
  id: string
  /** Its bytes don't match its id, or it can't be read. */
  problem: 'damaged' | 'unreadable'
  /** A good sealed copy from before is in the folder, and listed. */
  saved: boolean
}

/**
 * Reads a blob file back: every chunk authenticated (or BackupFormatError), and its bytes hashed.
 * The number of bytes when they match `id`, null when they don't.
 */
export async function checkBlobFile(
  file: string,
  keys: readonly Buffer[],
  id: string,
  signal?: AbortSignal,
): Promise<number | null> {
  const hash = createHash('sha256')
  let bytes = 0
  for await (const plain of readSealed(file, 'blob', keys, signal)) {
    hash.update(plain)
    bytes += plain.length
  }
  return hash.digest('hex') === id ? bytes : null
}

export interface SnapshotRead {
  manifest: Manifest
  /** The manifest's JSON exactly as sealed. */
  manifestText: string
}

/**
 * Reads a snapshot. With `database`, every chunk is read and authenticated, the database's bytes
 * go to it, and their size and hash must match the manifest; without, only the manifest is read
 * (its chunks authenticated, the rest of the file not).
 */
export async function readSnapshot(
  file: string,
  keys: readonly Buffer[],
  opts: { database?: (data: Buffer) => Promise<void>; signal?: AbortSignal | undefined } = {},
): Promise<SnapshotRead> {
  let head = Buffer.alloc(0)
  let read: SnapshotRead | null = null
  const hash = createHash('sha256')
  let bytes = 0
  const take = async (data: Buffer) => {
    if (data.length === 0) return
    hash.update(data)
    bytes += data.length
    await opts.database?.(data)
  }
  for await (const plain of readSealed(file, 'snapshot', keys, opts.signal)) {
    if (read !== null) {
      await take(plain)
      continue
    }
    head = Buffer.concat([head, plain])
    if (head.length < 4) continue
    const length = head.readUInt32BE(0)
    if (length > MAX_MANIFEST_BYTES) throw new BackupFormatError('the manifest is too large')
    if (head.length < 4 + length) continue
    const manifestText = head.subarray(4, 4 + length).toString('utf8')
    let parsed: unknown
    try {
      parsed = JSON.parse(manifestText)
    } catch {
      throw new BackupFormatError("the manifest isn't JSON")
    }
    const manifest = Manifest.safeParse(parsed)
    if (!manifest.success) throw new BackupFormatError('the manifest is not one this app knows')
    read = { manifest: manifest.data, manifestText }
    if (opts.database === undefined) return read
    await take(head.subarray(4 + length))
  }
  if (read === null) throw new BackupFormatError('the file ends before its manifest')
  const { database } = read.manifest
  if (bytes !== database.bytes || hash.digest('hex') !== database.sha256) {
    throw new BackupFormatError("the database in it doesn't match its manifest")
  }
  return read
}

/** The blobs a manifest lists that aren't in its folder. */
export async function missingBlobs(
  dir: string,
  key: Buffer,
  manifest: Manifest,
): Promise<ManifestBlob[]> {
  const missing: ManifestBlob[] = []
  for (const b of manifest.blobs) {
    if (!(await exists(join(dir, BLOBS_DIR, blobFileName(key, b.plugin, b.id))))) missing.push(b)
  }
  return missing
}

export interface SnapshotInput {
  /** The live database: copied with SQLite's backup API, which never blocks its writers. */
  sqlite: DatabaseSync
  /** The home's blobs folder. */
  blobsDir: string
  /** In the data home: the plain copy of the database lives here while it is checked and sealed. */
  workDir: string
  /** Where the snapshot and its blobs go. */
  dest: string
  key: Buffer
  kind: SnapshotKind
  /** The clock: a snapshot's time is read just before the database is copied. */
  now: () => Date
  /** Seal the blobs this folder doesn't have yet; false only lists them (premigrate, fallback). */
  copyBlobs: boolean
  /** Skip, making nothing, when the fingerprint is this one (an hourly run with no change). */
  unchanged?: string | null
  signal?: AbortSignal | undefined
  /** Reads a home blob; tests stand in for a disk that fails. */
  readFile?: (file: string, signal?: AbortSignal) => AsyncIterable<Buffer>
}

export type SnapshotOutcome =
  | { made: false; fingerprint: string }
  | {
      made: true
      name: string
      manifest: Manifest
      fingerprint: string
      /** Every blob it lists is in its folder. */
      whole: boolean
      /** Blobs sealed into the folder by this run. */
      newBlobs: number
      /** Home blobs that are damaged or can't be read: left out, or kept as their older copy. */
      problems: BlobProblem[]
      verifiedAt: Date
    }

/**
 * Makes one snapshot in `dest`: copies the database, checks the copy and strips what never leaves
 * the home, seals the blobs `dest` doesn't have yet, then the snapshot, and reads all of it back.
 * The plain copy never leaves the data home's work folder, and is removed whatever happens.
 */
export async function makeSnapshot(input: SnapshotInput): Promise<SnapshotOutcome> {
  const { dest, key, signal } = input
  await mkdir(input.workDir, { recursive: true })
  const copy = join(input.workDir, `${randomUUID()}.db`)
  try {
    const at = input.now()
    await copyDatabase(input.sqlite, copy, { rate: 256, signal })
    signal?.throwIfAborted()
    const checked = await checkCopy(copy, { prepare: true, keyId: keyIdOf(key) })
    if (!checked.ok) {
      throw new Error(`the database copy failed integrity_check: ${checked.problems.join('; ')}`)
    }
    const homeBlobs = await listHomeBlobs(input.blobsDir)
    const fingerprint = createHash('sha256')
      .update(checked.fingerprint ?? '')
      .update(homeBlobs.map((b) => `${b.plugin}/${b.id}`).join('\n'))
      .digest('hex')
    if (input.unchanged === fingerprint) return { made: false, fingerprint }

    const dbHash = createHash('sha256')
    let dbBytes = 0
    for await (const data of fileChunks(copy, signal)) {
      dbHash.update(data)
      dbBytes += data.length
    }

    await mkdir(join(dest, BLOBS_DIR), { recursive: true })
    const listed: ManifestBlob[] = []
    const problems: BlobProblem[] = []
    let newBlobs = 0
    const read = input.readFile ?? fileChunks
    for (const blob of homeBlobs) {
      signal?.throwIfAborted()
      const { file, ...entry } = blob
      const target = join(dest, BLOBS_DIR, blobFileName(key, blob.plugin, blob.id))
      if (!input.copyBlobs) {
        listed.push(entry)
        continue
      }
      // Sealed already, at the size the home's file has: listed, and left untouched, so a sync
      // client never sees it change.
      const there = await usable(target, key, blob.bytes)
      if (there === true) {
        listed.push(entry)
        continue
      }
      const hash = createHash('sha256')
      const source = async function* () {
        try {
          for await (const data of read(file, signal)) {
            hash.update(data)
            yield data
          }
        } catch (err) {
          if (signal?.aborted === true) throw err
          throw new SourceError(err)
        }
      }
      try {
        // A copy already here (of another size) is replaced only by a complete new one whose
        // bytes matched the id; otherwise it stays as it is.
        await writeSealed({
          file: target,
          kind: 'blob',
          key,
          source: source(),
          signal,
          replace: there === false,
          beforeCommit: () => {
            if (hash.digest('hex') !== blob.id) throw new DamagedBlobError()
          },
        })
      } catch (err) {
        // Deleted by its portal since it was listed: it isn't in this snapshot.
        if (err instanceof SourceError && isMissing(err.cause)) continue
        if (err instanceof DamagedBlobError || err instanceof SourceError) {
          // The home's file broke, or can't be read. A sealed copy already here is never removed
          // for that: it is kept, and listed while it still checks, so a restore brings it back.
          const saved =
            there === false
              ? await checkBlobFile(target, [key], blob.id, signal).catch(() => null)
              : null
          if (saved !== null) listed.push({ ...entry, bytes: saved })
          problems.push({
            plugin: blob.plugin,
            id: blob.id.slice(0, 12),
            problem: err instanceof DamagedBlobError ? 'damaged' : 'unreadable',
            saved: saved !== null,
          })
          continue
        }
        // Another run sealed the same blob a moment ago: it is there, which is all that counts.
        if (!(err instanceof FileExistsError)) throw err
      }
      // Read back. A new file that doesn't authenticate or match its id goes, so the next run
      // seals it again.
      const bytes = await checkBlobFile(target, [key], blob.id, signal).catch((err: unknown) => {
        if (err instanceof BackupFormatError) return null
        throw err
      })
      if (bytes === null) {
        await rm(target, { force: true })
        throw new BackupFormatError("a portal file didn't read back as it was written")
      }
      newBlobs++
      listed.push(entry)
    }

    const manifest: Manifest = {
      format: 1,
      kind: input.kind,
      at: at.toISOString(),
      app: APP_VERSION,
      build: BUILD.id,
      schema: checked.schema,
      database: { bytes: dbBytes, sha256: dbHash.digest('hex') },
      blobs: listed,
    }
    const manifestText = JSON.stringify(manifest)
    const length = Buffer.alloc(4)
    length.writeUInt32BE(Buffer.byteLength(manifestText))
    const source = async function* () {
      yield Buffer.concat([length, Buffer.from(manifestText, 'utf8')])
      yield* fileChunks(copy, signal)
    }
    const name = await freeName(dest, input.kind, at)
    const file = join(dest, name)
    await writeSealed({ file, kind: 'snapshot', key, source: source(), signal })

    // Read back: a snapshot counts as good only once every chunk has been authenticated. One
    // that doesn't is this run's own file, so it goes; older snapshots are never touched here.
    // So does one whose read-back was cut off (a timeout, a stop): it was never verified, and
    // left under its name, retention could count it in place of a verified one.
    try {
      const back = await readSnapshot(file, [key], { database: () => Promise.resolve(), signal })
      if (back.manifestText !== manifestText) {
        throw new BackupFormatError(`${name} didn't read back as it was written`)
      }
    } catch (err) {
      await rm(file, { force: true }).catch(() => undefined)
      throw err
    }
    const whole = (await missingBlobs(dest, key, manifest)).length === 0
    return {
      made: true,
      name,
      manifest,
      fingerprint,
      whole,
      newBlobs,
      problems,
      verifiedAt: new Date(),
    }
  } finally {
    for (const file of [copy, `${copy}-journal`, `${copy}-wal`, `${copy}-shm`]) {
      await rm(file, { force: true }).catch(() => undefined)
    }
  }
}

export interface SnapshotEntry {
  name: string
  file: string
  /** The key id from its header; null when even that can't be read. */
  keyId: string | null
  /** Its manifest, when it was made under one of the keys at hand and opens. */
  manifest: Manifest | null
  /** Why its manifest wasn't read: another key, or damage. Null when it was. */
  problem: string | null
  /** Made under a key that isn't at hand: never pruned, and its blobs aren't touched. */
  foreign: boolean
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** Every snapshot file in `dir`, newest first by manifest; unfinished files are ignored. */
export async function listSnapshots(
  dir: string,
  keys: readonly Buffer[],
): Promise<SnapshotEntry[]> {
  let names: string[]
  try {
    names = (await readdir(dir)).filter(isSnapshotName)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
  const entries: SnapshotEntry[] = []
  for (const name of names) {
    const file = join(dir, name)
    const entry: SnapshotEntry = {
      name,
      file,
      keyId: null,
      manifest: null,
      problem: null,
      foreign: false,
    }
    try {
      entry.keyId = (await readHeader(file)).keyId
      const read = await readSnapshot(file, keys)
      // Only the manifest's chunks were read: a file cut short or added to after them shows in
      // its size, which the manifest fixes. Such a file counts as damaged, not as a good one.
      const plain = 4 + Buffer.byteLength(read.manifestText) + read.manifest.database.bytes
      if ((await stat(file)).size !== sealedSize(plain)) {
        throw new BackupFormatError("its size doesn't match its manifest: cut short or added to")
      }
      entry.manifest = read.manifest
    } catch (err) {
      entry.foreign = err instanceof WrongKeyError
      entry.problem = message(err)
    }
    entries.push(entry)
  }
  const at = (e: SnapshotEntry) => e.manifest?.at ?? ''
  return entries.sort((a, b) => at(b).localeCompare(at(a)) || b.name.localeCompare(a.name))
}

/**
 * Which snapshot files retention removes: each kind keeps its newest, by manifest time. `keep`,
 * the snapshot a run just made, is never among them, even when the clock was wrong.
 */
export function planRetention(
  entries: readonly SnapshotEntry[],
  keep: string | null = null,
): SnapshotEntry[] {
  const byKind = new Map<SnapshotKind, SnapshotEntry[]>()
  for (const e of entries) {
    if (e.manifest === null || e.name === keep) continue
    byKind.set(e.manifest.kind, [...(byKind.get(e.manifest.kind) ?? []), e])
  }
  return [...byKind].flatMap(([kind, list]) => {
    const count = SNAPSHOT_RETENTION[kind]
    if (count === undefined) return []
    const reserved = entries.some((e) => e.name === keep && e.manifest?.kind === kind) ? 1 : 0
    return list
      .sort((a, b) => (b.manifest?.at ?? '').localeCompare(a.manifest?.at ?? ''))
      .slice(Math.max(0, count - reserved))
  })
}

export interface PruneResult {
  /** Snapshot files removed. */
  snapshots: string[]
  /** Blob files removed because no kept snapshot lists them. */
  blobs: number
  /** Why nothing was pruned: a snapshot under this key that can't be opened. */
  stopped: string | null
}

/**
 * Applies retention in `dir`, then removes the blob files no kept snapshot lists. Every snapshot's
 * manifest is read first: when one made under this key can't be opened, nothing is removed. Files
 * made under another key are left alone, and so is a blob file younger than `graceMs`, which a
 * run in another process may be about to list.
 */
export async function pruneFolder(
  dir: string,
  key: Buffer,
  opts: { graceMs: number; now: Date; keep?: string | null },
): Promise<PruneResult> {
  const entries = await listSnapshots(dir, [key])
  const broken = entries.find((e) => e.problem !== null && !e.foreign)
  if (broken !== undefined) {
    return { snapshots: [], blobs: 0, stopped: `${broken.name}: ${broken.problem ?? ''}` }
  }
  const doomed = planRetention(entries, opts.keep ?? null)
  const gone = new Set(doomed.map((e) => e.name))
  for (const e of doomed) await rm(e.file, { force: true })

  const listed = new Set<string>()
  for (const e of entries) {
    if (gone.has(e.name) || e.manifest === null) continue
    for (const b of e.manifest.blobs) listed.add(`${b.plugin}/${b.id}`)
  }
  const kept = new Set<string>()
  for (const both of listed) {
    const [plugin = '', id = ''] = both.split('/')
    kept.add(blobFileName(key, plugin, id))
  }
  const ours = keyIdOf(key)
  let blobs = 0
  let names: string[] = []
  try {
    names = await readdir(join(dir, BLOBS_DIR))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  for (const name of names) {
    if (!name.endsWith('.blob') || name.startsWith('.') || kept.has(name)) continue
    const file = join(dir, BLOBS_DIR, name)
    try {
      const { mtimeMs } = await stat(file)
      if (opts.now.getTime() - mtimeMs < opts.graceMs) continue
      if ((await readHeader(file)).keyId !== ours) continue
    } catch {
      continue
    }
    await rm(file, { force: true })
    blobs++
  }
  return { snapshots: doomed.map((e) => e.name), blobs, stopped: null }
}

const HOUR = 60 * 60_000
/** A run a few minutes early still counts: the scheduler's minute can drift a little. */
const SLACK = 10 * 60_000

/**
 * The kind a scheduled run makes: weekly when the newest weekly is a week old, daily when the
 * newest daily or weekly is a day old, and hourly otherwise (skipped when nothing changed).
 */
export function chooseKind(now: Date, entries: readonly SnapshotEntry[]): SnapshotKind {
  const t = now.getTime()
  // A snapshot dated ahead of now (the clock was wrong) doesn't put the next daily off.
  const newest = (kinds: readonly SnapshotKind[]) =>
    Math.max(
      ...entries
        .filter((e) => e.manifest !== null && kinds.includes(e.manifest.kind))
        .map((e) => Date.parse(e.manifest?.at ?? ''))
        .filter((at) => at <= t + HOUR),
      Number.NEGATIVE_INFINITY,
    )
  if (t - newest(['weekly']) >= 7 * 24 * HOUR - SLACK) return 'weekly'
  if (t - newest(['daily', 'weekly']) >= 24 * HOUR - SLACK) return 'daily'
  return 'hourly'
}

/**
 * The names this code gives unfinished files (format.ts): a dot, a snapshot's or a blob's own
 * name, 8 hex digits and `.tmp`. Anything else in the owner's folder is never touched.
 */
const OUR_TEMP =
  /^\.(?:silas-portals-\d{8}T\d{6}Z-[a-z]+(?:-\d+)?\.snapshot|[0-9a-f]{40}\.blob)\.[0-9a-f]{8}\.tmp$/

/**
 * Removes what a crash left, once older than `olderThanMs`: everything in the work folder (plain
 * copies and staging folders), and in a backup folder and its blobs only our unfinished files.
 */
export async function sweepLeftovers(
  workDir: string,
  folders: readonly string[],
  olderThanMs: number,
): Promise<void> {
  const now = Date.now()
  const dirs = [
    { dir: workDir, all: true },
    ...folders.flatMap((f) => [
      { dir: f, all: false },
      { dir: join(f, BLOBS_DIR), all: false },
    ]),
  ]
  for (const { dir, all } of dirs) {
    let names: string[]
    try {
      names = await readdir(dir)
    } catch {
      continue
    }
    for (const name of names) {
      if (!all && !OUR_TEMP.test(name)) continue
      const file = join(dir, name)
      try {
        const s = await stat(file)
        if (now - s.mtimeMs <= olderThanMs) continue
        if (s.isFile()) await rm(file, { force: true })
        else if (all && s.isDirectory()) await rm(file, { recursive: true, force: true })
      } catch {
        // Gone already, or in use: the next run tries again.
      }
    }
  }
}

/** Opens a file for writing a staged database, for readSnapshot's `database`. */
export async function fileSink(file: string): Promise<{
  write: (data: Buffer) => Promise<void>
  close: () => Promise<void>
}> {
  const fh = await open(file, 'wx', 0o600)
  return {
    write: async (data) => {
      await fh.write(data)
    },
    close: async () => {
      await fh.sync()
      await fh.close()
    },
  }
}
