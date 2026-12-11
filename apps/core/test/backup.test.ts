// Encrypted backups (ADR-0021, #71), with synthetic data only: the sealed format refuses changed,
// cut-short and foreign files; a run writes nothing readable outside the data home; an unchanged
// hour is skipped; an offline folder falls back to the home; pruning never runs on a damaged set;
// and verify checks a snapshot as a restore would.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BackupFormatError,
  CHUNK_BYTES,
  readSealed,
  WrongKeyError,
  writeSealed,
} from '../src/backup/format.ts'
import { runBackup } from '../src/backup/run.ts'
import { readStatus, writeFolder } from '../src/backup/settings.ts'
import {
  BLOBS_DIR,
  chooseKind,
  listSnapshots,
  makeSnapshot,
  planRetention,
  pruneFolder,
  sweepLeftovers,
  type SnapshotEntry,
} from '../src/backup/snapshot.ts'
import { stageSnapshot } from '../src/backup/stage.ts'
import { startCore } from '../src/core.ts'
import { openDatabase, type Db } from '../src/db/client.ts'
import { copyDatabase } from '../src/db/copy.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { doctor, syncedFolderOf } from '../src/ops/doctor.ts'
import { ensureDirs, resolvePaths, type Paths } from '../src/paths.ts'
import { ProfileStore } from '../src/profile/store.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import { SecretStore } from '../src/secrets/store.ts'
import { examplePlugin, silentLogger, tempHome, testConfig } from './helpers.ts'

// Real key derivation, sealing and database copies: past vitest's 5 seconds on a loaded CI runner.
vi.setConfig({ testTimeout: 30_000 })

/** Invented values that must never appear in a backup folder in the clear. */
const NOTE = 'zebra-quartz-note-7731'
const SECRET = 'fake-token-plum-4402'
const PHOTO = Buffer.concat([Buffer.from('fake-photo-ochre-9150'), randomBytes(200_000)])
const photoId = createHash('sha256').update(PHOTO).digest('hex')

let home: string
let cleanup: () => Promise<void>
let offsite: string
let paths: Paths
let db: Db
let key: Buffer
const log = silentLogger()

beforeEach(async () => {
  ;({ home, cleanup } = await tempHome())
  offsite = await mkdtemp(join(tmpdir(), 'wb-offsite-'))
  paths = resolvePaths(home)
  await ensureDirs(paths)
  db = openDatabase(paths.db)
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  key = randomBytes(32)
  await writeFile(paths.devMasterKey, key.toString('base64'))
  db.sqlite
    .prepare("INSERT INTO settings VALUES ('example', 'note', ?, '2026-11-06T00:00:00.000Z')")
    .run(JSON.stringify(NOTE))
  await (await SecretStore.open(db, key, new Scrubber())).set('example.token', SECRET)
  await mkdir(join(paths.blobs, 'example'), { recursive: true })
  await writeFile(join(paths.blobs, 'example', `${photoId}.jpg`), PHOTO)
})
afterEach(async () => {
  db.close()
  await rm(offsite, { recursive: true, force: true })
  await cleanup()
})

async function allFiles(dir: string): Promise<string[]> {
  const out: string[] = []
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...(await allFiles(p)))
    else out.push(p)
  }
  return out
}

const plain = async function* (data: Buffer) {
  for (let i = 0; i < data.length; i += 10_000) {
    await Promise.resolve()
    yield data.subarray(i, i + 10_000)
  }
  if (data.length === 0) await Promise.resolve()
}

async function openAll(file: string, keys: Buffer[]): Promise<Buffer> {
  const parts: Buffer[] = []
  for await (const p of readSealed(file, 'blob', keys)) parts.push(p)
  return Buffer.concat(parts)
}

describe('the sealed format', () => {
  it('round-trips, and refuses a changed, cut-short, extended or foreign file', async () => {
    for (const size of [0, 1, CHUNK_BYTES, 2 * CHUNK_BYTES + 5]) {
      const data = randomBytes(size)
      const file = join(offsite, `f${String(size)}.blob`)
      await writeSealed({ file, kind: 'blob', key, source: plain(data) })
      expect((await openAll(file, [key])).equals(data)).toBe(true)
    }
    const file = join(offsite, `f${String(2 * CHUNK_BYTES + 5)}.blob`)
    const sealed = await readFile(file)

    const flipped = Buffer.from(sealed)
    flipped[flipped.length - 100] = (flipped[flipped.length - 100] ?? 0) ^ 1
    await writeFile(join(offsite, 'flipped.blob'), flipped)
    await expect(openAll(join(offsite, 'flipped.blob'), [key])).rejects.toThrow(BackupFormatError)

    // Cut exactly after the first full chunk: every byte left is authentic, but it isn't the end.
    await writeFile(join(offsite, 'cut.blob'), sealed.subarray(0, 46 + CHUNK_BYTES + 16))
    await expect(openAll(join(offsite, 'cut.blob'), [key])).rejects.toThrow(BackupFormatError)

    await writeFile(join(offsite, 'longer.blob'), Buffer.concat([sealed, Buffer.alloc(16)]))
    await expect(openAll(join(offsite, 'longer.blob'), [key])).rejects.toThrow(BackupFormatError)

    await expect(openAll(file, [randomBytes(32)])).rejects.toThrow(WrongKeyError)
    await expect(async () => {
      await readSealed(file, 'snapshot', [key]).next()
    }).rejects.toThrow(/not a snapshot/)

    // A fresh salt per file: the same bytes sealed twice share nothing past the magic.
    await writeSealed({ file: join(offsite, 'a.blob'), kind: 'blob', key, source: plain(PHOTO) })
    await writeSealed({ file: join(offsite, 'b.blob'), kind: 'blob', key, source: plain(PHOTO) })
    const [a, b] = await Promise.all(['a', 'b'].map((n) => readFile(join(offsite, `${n}.blob`))))
    expect(a?.subarray(6, 38).equals(b?.subarray(6, 38) ?? Buffer.alloc(0))).toBe(false)
    expect(a?.subarray(46, 200).equals(b?.subarray(46, 200) ?? Buffer.alloc(0))).toBe(false)
    // Nothing is ever written over an existing file.
    await expect(
      writeSealed({ file: join(offsite, 'a.blob'), kind: 'blob', key, source: plain(PHOTO) }),
    ).rejects.toThrow(/already exists/)
    expect((await readdir(offsite)).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })
})

describe('a backup run', () => {
  it('writes only ciphertext to the folder, with no machine paths, and verifies', async () => {
    await writeFolder(db, offsite)
    const profile = await ProfileStore.open(db, log)
    await profile.update({ exportFolders: [join(home, 'exports-somewhere')] })
    const run = await runBackup({ db, paths, key, log }, 'manual')
    expect(run).toMatchObject({ place: 'folder', fellBack: null, kind: 'manual' })
    if (!run.outcome.made) throw new Error('not made')
    expect(run.outcome).toMatchObject({ whole: true, newBlobs: 1 })

    const files = await allFiles(offsite)
    expect(files).toHaveLength(2)
    for (const f of files) {
      const bytes = await readFile(f)
      for (const marker of [NOTE, SECRET, 'fake-photo-ochre', home, offsite, 'SQLite format']) {
        expect(bytes.includes(Buffer.from(marker))).toBe(false)
      }
    }
    // Nothing plain stays behind in the home's work folder either.
    expect(await allFiles(join(paths.backups, '.work'))).toEqual([])

    // Staged as a restore would: the data and the secret are there, the folder rows are not.
    const staged = join(paths.backups, '.work', 'check')
    const result = await stageSnapshot({
      file: join(offsite, run.outcome.name),
      keys: [key],
      stagingDir: staged,
      migrations: [CORE_MIGRATIONS],
      writeBlobs: true,
    })
    expect(result).toMatchObject({ secrets: 1, blobs: 1, missing: [], bad: [] })
    expect(JSON.stringify(result.manifest)).not.toContain(home)
    const copy = openDatabase(result.db)
    try {
      const rows = copy.sqlite.prepare('SELECT owner, key, value FROM settings').all()
      expect(JSON.stringify(rows)).toContain(NOTE)
      expect(JSON.stringify(rows)).not.toContain(offsite)
      expect(JSON.stringify(rows)).not.toContain('exports-somewhere')
    } finally {
      copy.close()
    }
    const restored = await readFile(join(staged, BLOBS_DIR, 'example', `${photoId}.jpg`))
    expect(restored.equals(PHOTO)).toBe(true)

    // A blob file swapped for another, or gone, is caught.
    const blobs = join(offsite, BLOBS_DIR)
    const [blob] = await readdir(blobs)
    if (blob === undefined) throw new Error('no blob')
    await writeSealed({
      file: join(blobs, 'other.blob'),
      kind: 'blob',
      key,
      source: plain(randomBytes(9)),
    })
    await rm(join(blobs, blob))
    await writeFile(join(blobs, blob), await readFile(join(blobs, 'other.blob')))
    const swapped = await stageSnapshot({
      file: join(offsite, run.outcome.name),
      keys: [key],
      stagingDir: join(paths.backups, '.work', 'check2'),
      migrations: [CORE_MIGRATIONS],
      writeBlobs: false,
    })
    expect(swapped.bad).toHaveLength(1)
  })

  it('skips an hour with no change but core bookkeeping, and backs up a real change', async () => {
    const at = (h: number) => () => new Date(Date.UTC(2026, 10, 6, h, 7))
    const first = await runBackup({ db, paths, key, log, now: at(1) }, 'scheduled')
    expect(first.kind).toBe('weekly')
    expect(first.place).toBe('home')
    db.sqlite.exec(
      "INSERT INTO jobs (name, covered_until) VALUES ('core.alive', '2026-11-06T02:00:00.000Z')",
    )
    const second = await runBackup({ db, paths, key, log, now: at(2) }, 'scheduled')
    expect(second.kind).toBe('hourly')
    expect(second.outcome.made).toBe(false)
    db.sqlite.exec("UPDATE settings SET value = '\"changed\"' WHERE owner = 'example'")
    const third = await runBackup({ db, paths, key, log, now: at(3) }, 'scheduled')
    expect(third.outcome.made).toBe(true)
    expect((await listSnapshots(paths.backups, [key])).map((s) => s.manifest?.kind)).toEqual([
      'hourly',
      'weekly',
    ])
  })

  it('makes its snapshot while the live connection is inside a write transaction', async () => {
    // The flaky empty-home failure: a job's transaction was open when the copy's first step ran,
    // and node:sqlite rejected it with "not an error" instead of trying again.
    db.sqlite.exec(
      "BEGIN IMMEDIATE; UPDATE settings SET value = '\"mid-write\"' WHERE owner = 'example'",
    )
    const committed = new Promise<void>((resolve) =>
      setTimeout(() => {
        db.sqlite.exec('COMMIT')
        resolve()
      }, 60),
    )
    const run = await runBackup({ db, paths, key, log }, 'manual')
    await committed
    expect(run.outcome.made).toBe(true)
  })

  it('still fails, and leaves no copy, when the live connection stays busy writing', async () => {
    db.sqlite.exec('BEGIN IMMEDIATE')
    const file = join(home, 'copy.db')
    try {
      await expect(copyDatabase(db.sqlite, file, { waitsMs: [1, 1] })).rejects.toThrow(
        'the database stayed busy with a write; the copy gave up after 3 tries',
      )
    } finally {
      db.sqlite.exec('ROLLBACK')
    }
    expect(existsSync(file)).toBe(false)
  })

  it('takes an encrypted premigrate snapshot before core applies a migration', async () => {
    const core = await startCore(testConfig(home, { devPlugins: true }), {
      stdout: false,
      plugins: [examplePlugin],
    })
    await core.stop('test done')
    const [snapshot] = await listSnapshots(paths.backups, [key])
    expect(snapshot?.manifest?.kind).toBe('premigrate')
    expect(snapshot?.manifest?.blobs).toHaveLength(1)
    expect(snapshot?.manifest?.schema.example).toBeUndefined()
  })

  it('refuses a folder that leads into the data home at run time, and backs up in the home', async () => {
    // Set while it was a plain folder, then swapped for a junction into the home.
    const inner = join(home, 'inner')
    await mkdir(inner)
    const link = join(offsite, 'jx')
    await symlink(inner, link, 'junction')
    await writeFolder(db, link)
    const run = await runBackup({ db, paths, key, log }, 'manual')
    expect(run.place).toBe('home')
    expect(run.fellBack?.message).toMatch(/leads into the data home/)
    expect(await readdir(inner)).toEqual([])

    // A plain folder outside the home is still used.
    await writeFolder(db, offsite)
    expect((await runBackup({ db, paths, key, log }, 'manual')).place).toBe('folder')
  })

  it('finds a missing folder before it follows any link on it, so an offline share fails fast', async () => {
    // A path the link check would refuse: the offline check answers first, without the
    // synchronous file-system calls that wait out a network timeout on an unreachable share.
    await writeFolder(db, join(home, 'unplugged'))
    const run = await runBackup({ db, paths, key, log }, 'manual')
    expect(run.place).toBe('home')
    expect(run.fellBack?.message).toMatch(/missing or offline/)
  })

  it('falls back to the data home when the folder is offline, and the doctor says so', async () => {
    await writeFolder(db, join(offsite, 'unplugged'))
    const run = await runBackup({ db, paths, key, log }, 'manual')
    expect(run.place).toBe('home')
    expect(run.fellBack?.message).toMatch(/missing or offline/)
    expect((await readStatus(db)).last?.place).toBe('home')

    const config = testConfig(home)
    const checks = await doctor(config, {
      plugins: [examplePlugin],
      nodeVersion: '26.13.0',
      platform: 'linux',
    })
    const level = (n: string) => checks.find((c) => c.name === n)?.level
    expect(level('Backup folder')).toBe('warn')
    // The fallback is fresh, but no copy has reached the folder: that is what the line says.
    expect(checks.find((c) => c.name === 'Backups')?.detail).toMatch(
      /none has reached the backup folder/,
    )
    const later = await doctor(config, {
      plugins: [examplePlugin],
      nodeVersion: '26.13.0',
      platform: 'linux',
      now: () => new Date(Date.now() + 2 * 24 * 60 * 60_000),
    })
    expect(later.find((c) => c.name === 'Backups')?.detail).toMatch(/over a day old/)
  })
})

describe('pruning', () => {
  it('keeps the newest of each kind, and prunes nothing when a snapshot under this key is damaged', async () => {
    const entry = (kind: string, hour: number): SnapshotEntry =>
      ({
        name: `${kind}-${String(hour)}`,
        manifest: { kind, at: new Date(Date.UTC(2026, 10, 1, hour)).toISOString() },
      }) as unknown as SnapshotEntry

    const doomed = planRetention([
      ...Array.from({ length: 26 }, (_, h) => entry('hourly', h)),
      ...Array.from({ length: 3 }, (_, h) => entry('manual', h)),
    ])
    expect(doomed.map((e) => e.name)).toEqual(['hourly-1', 'hourly-0'])
    const now = new Date(Date.UTC(2026, 10, 8))
    expect(chooseKind(now, [entry('weekly', 0)])).toBe('weekly')
    // A weekly dated far ahead (a wrong clock) doesn't put the next one off.
    expect(chooseKind(now, [entry('weekly', 24 * 400)])).toBe('weekly')
    // The snapshot a run just made is kept, even when the clock put it among the oldest.
    const list = Array.from({ length: 25 }, (_, h) => entry('hourly', h))
    expect(planRetention(list, 'hourly-0').map((e) => e.name)).toEqual(['hourly-1'])

    await writeFolder(db, offsite)
    const run = await runBackup({ db, paths, key, log, blobGraceMs: 0 }, 'manual')
    if (!run.outcome.made) throw new Error('not made')
    // A file under another key is never touched; an unopenable one of ours stops all pruning.
    await writeSealed({
      file: join(offsite, 'silas-portals-20200101T000000Z-hourly.snapshot'),
      kind: 'snapshot',
      key: randomBytes(32),
      source: plain(Buffer.from('x')),
    })
    await writeFile(join(offsite, BLOBS_DIR, 'unlisted.blob'), Buffer.alloc(0))
    await writeSealed({
      file: join(offsite, BLOBS_DIR, 'orphan.blob'),
      kind: 'blob',
      key,
      source: plain(Buffer.from('y')),
    })
    const damaged = join(offsite, 'silas-portals-20200102T000000Z-hourly.snapshot')
    await writeFile(damaged, (await readFile(join(offsite, run.outcome.name))).subarray(0, 60))
    const stopped = await pruneFolder(offsite, key, { graceMs: 0, now: new Date() })
    expect(stopped.stopped).toMatch(/20200102T000000Z/)
    expect(await readdir(join(offsite, BLOBS_DIR))).toContain('orphan.blob')

    await rm(damaged)
    const pruned = await pruneFolder(offsite, key, {
      graceMs: 0,
      now: new Date(Date.now() + 60_000),
    })
    expect(pruned).toMatchObject({ stopped: null, blobs: 1 })
    const left = await readdir(join(offsite, BLOBS_DIR))
    expect(left).not.toContain('orphan.blob')
    expect(left).toContain('unlisted.blob')
    expect(await readdir(offsite)).toContain('silas-portals-20200101T000000Z-hourly.snapshot')
  })

  it('seals a cut-short portal file again, and counts a resized snapshot as damaged', async () => {
    await writeFolder(db, offsite)
    const first = await runBackup({ db, paths, key, log }, 'manual')
    if (!first.outcome.made) throw new Error('not made')
    const [blob] = await readdir(join(offsite, BLOBS_DIR))
    const blobFile = join(offsite, BLOBS_DIR, blob ?? '')
    await writeFile(blobFile, (await readFile(blobFile)).subarray(0, 5000))
    const second = await runBackup({ db, paths, key, log }, 'manual')
    expect(second.outcome).toMatchObject({ made: true, newBlobs: 1, whole: true })

    const { name } = first.outcome
    const snapshot = join(offsite, name)
    await writeFile(snapshot, Buffer.concat([await readFile(snapshot), Buffer.alloc(32)]))
    const listed = await listSnapshots(offsite, [key])
    expect(listed.find((s) => s.name === name)?.problem).toMatch(/size/)
  })
})

describe('a broken source never costs a good copy', () => {
  it('keeps the sealed copy when the home file is cut short, lists it, and the doctor says so', async () => {
    await writeFolder(db, offsite)
    await runBackup({ db, paths, key, log }, 'manual')
    const [blob] = await readdir(join(offsite, BLOBS_DIR))
    const copy = join(offsite, BLOBS_DIR, blob ?? '')
    const before = await readFile(copy)
    await writeFile(join(paths.blobs, 'example', `${photoId}.jpg`), PHOTO.subarray(0, 1000))

    const run = await runBackup({ db, paths, key, log }, 'manual')
    if (!run.outcome.made) throw new Error('not made')
    const problem = { plugin: 'example', id: photoId.slice(0, 12), problem: 'damaged', saved: true }
    expect(run.outcome.problems).toEqual([problem])
    expect(run.outcome.manifest.blobs).toEqual([
      { plugin: 'example', id: photoId, type: 'image/jpeg', bytes: PHOTO.length },
    ])
    expect(run.outcome.whole).toBe(true)
    expect((await readFile(copy)).equals(before)).toBe(true)
    expect((await readStatus(db)).blobProblems).toEqual([problem])
    const checks = await doctor(testConfig(home), {
      plugins: [examplePlugin],
      nodeVersion: '26.13.0',
      platform: 'linux',
    })
    expect(checks.find((c) => c.name === 'Portal files')).toMatchObject({ level: 'warn' })
  })

  it('goes on without a home file that cannot be read, and records it', async () => {
    const eio = Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' })
    const out = await makeSnapshot({
      sqlite: db.sqlite,
      blobsDir: paths.blobs,
      workDir: join(paths.backups, '.work'),
      dest: offsite,
      key,
      kind: 'manual',
      now: () => new Date(),
      copyBlobs: true,
      readFile: () => ({ [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(eio) }) }),
    })
    if (!out.made) throw new Error('not made')
    expect(out.problems).toEqual([
      { plugin: 'example', id: photoId.slice(0, 12), problem: 'unreadable', saved: false },
    ])
    expect(out.manifest.blobs).toEqual([])
    expect(await readdir(join(offsite, BLOBS_DIR))).toEqual([])
  })

  it('sweeps only the unfinished files it made, never the files of the owner', async () => {
    const old = new Date(Date.now() - 3 * 24 * 60 * 60_000)
    const theirs = [join(offsite, 'notes-20251231.tmp'), join(offsite, '.notes.20251231.tmp')]
    const ours = join(offsite, '.silas-portals-20261106T120700Z-hourly.snapshot.0a1b2c3d.tmp')
    for (const f of [...theirs, ours]) {
      await writeFile(f, 'x')
      await utimes(f, old, old)
    }
    await sweepLeftovers(join(paths.backups, '.work'), [offsite], 24 * 60 * 60_000)
    expect(theirs.map((f) => existsSync(f))).toEqual([true, true])
    expect(existsSync(ours)).toBe(false)
  })
})

describe('the doctor', () => {
  it('can tell a data home inside a synced folder', () => {
    const root = join(tmpdir(), 'Synced')
    expect(syncedFolderOf(join(root, 'Home'), { OneDrive: root })).toBe(root)
    // A home whose folder name starts with two dots is still inside the synced folder.
    expect(syncedFolderOf(join(root, '..Home'), { OneDrive: root })).toBe(root)
    expect(syncedFolderOf(join(tmpdir(), 'Dropbox', 'Home'), {})).toMatch(/Dropbox$/)
    expect(syncedFolderOf(join(tmpdir(), 'Home'), {})).toBeNull()
  })
})
