// The restore drill (ADR-0021, #71), with synthetic data only: a snapshot goes onto a fresh home
// with a different master key, and the data, the portal files and the secrets come back. Also:
// a home with data is refused unless replaced, and then a safety snapshot comes first; a swap cut
// off half way blocks the home until restore finishes it; an archive naming a path outside the
// staging folder is refused; and the recovery key's form catches a typo.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { keyIdOf, writeSealed } from '../src/backup/format.ts'
import { fileStore } from '../src/backup/keys.ts'
import { decodeRecoveryKey, encodeRecoveryKey } from '../src/backup/recovery-key.ts'
import { restore, type RestoreInput } from '../src/backup/restore.ts'
import { runBackup } from '../src/backup/run.ts'
import { writeFolder } from '../src/backup/settings.ts'
import { listSnapshots, readSnapshot } from '../src/backup/snapshot.ts'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { withDatabase } from '../src/ops/database.ts'
import { ensureDirs, resolvePaths, type Paths } from '../src/paths.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import { SecretStore } from '../src/secrets/store.ts'
import { silentLogger, testConfig } from './helpers.ts'

const NOTE = 'zebra-quartz-note-7731'
const SECRET = 'fake-token-plum-4402'
const PHOTO = Buffer.concat([Buffer.from('fake-photo-ochre-9150'), randomBytes(150_000)])
const photoId = createHash('sha256').update(PHOTO).digest('hex')
const log = silentLogger()

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'wb-restore-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

interface Home {
  home: string
  paths: Paths
  key: Buffer
}

/** A home with its own key and a migrated database: with data, or fresh as after a first start. */
async function makeHome(name: string, data: string | null): Promise<Home> {
  const home = join(root, name)
  const paths = resolvePaths(home)
  await ensureDirs(paths)
  const key = randomBytes(32)
  await writeFile(paths.devMasterKey, key.toString('base64'))
  const db = openDatabase(paths.db)
  try {
    await migrate(db.sqlite, [CORE_MIGRATIONS])
    if (data !== null) {
      db.sqlite
        .prepare("INSERT INTO settings VALUES ('example', 'note', ?, '2026-11-06T00:00:00.000Z')")
        .run(JSON.stringify(data))
      await (await SecretStore.open(db, key, new Scrubber())).set('example.token', SECRET)
      await mkdir(join(paths.blobs, 'example'), { recursive: true })
      await writeFile(join(paths.blobs, 'example', `${photoId}.jpg`), PHOTO)
      db.sqlite.exec(
        "INSERT INTO ai_usage (at, day, source, model, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, usd, stop, estimated) VALUES ('2026-11-06T00:00:00.000Z', '2026-11-06', 'core:example', 'fake', 1, 0, 0, 1, 0, 'end', 0)",
      )
    }
  } finally {
    db.close()
  }
  return { home, paths, key }
}

/** Home A's data, backed up to an offsite folder; the snapshot's path. */
async function backedUp(a: Home): Promise<string> {
  const offsite = join(root, 'offsite')
  await mkdir(offsite, { recursive: true })
  const db = openDatabase(a.paths.db)
  try {
    await writeFolder(db, offsite)
    const run = await runBackup({ db, paths: a.paths, key: a.key, log }, 'manual')
    if (!run.outcome.made) throw new Error('not made')
    return join(offsite, run.outcome.name)
  } finally {
    db.close()
  }
}

const input = (to: Home, file: string | null, a: Home | null): RestoreInput => ({
  paths: to.paths,
  file,
  keys: fileStore(to.home),
  // The owner pastes A's recovery key: shown by export, read back through its form.
  typedKey: () => Promise.resolve(a === null ? null : decodeRecoveryKey(encodeRecoveryKey(a.key))),
  replace: false,
  partial: false,
  migrations: [CORE_MIGRATIONS],
})

async function readBack(home: Home, key: Buffer) {
  const db = openDatabase(home.paths.db)
  try {
    const secret = await (await SecretStore.open(db, key, new Scrubber())).get('example.token')
    const rows = db.sqlite.prepare('SELECT owner, key, value FROM settings').all()
    return { secret, settings: JSON.stringify(rows) }
  } finally {
    db.close()
  }
}

describe('the restore drill', () => {
  it('brings data, portal files and secrets back onto a fresh home with another key', async () => {
    const a = await makeHome('a', NOTE)
    const file = await backedUp(a)
    const b = await makeHome('b', null)
    expect(keyIdOf(b.key)).not.toBe(keyIdOf(a.key))

    const report = await restore(input(b, file, a))
    expect(report).toMatchObject({ secrets: 1, blobs: 1, leftOut: [], safety: null })
    expect(report.previousKeyId).toBe(keyIdOf(b.key))

    // The key travelled with the data; B's own is kept under its id, never lost.
    const keys = fileStore(b.home)
    expect((await keys.current())?.equals(a.key)).toBe(true)
    expect((await keys.byId(keyIdOf(b.key)))?.equals(b.key)).toBe(true)

    // The stored secret reads back with the home's key as it now is.
    const back = await readBack(b, a.key)
    expect(back.secret).toBe(SECRET)
    expect(back.settings).toContain(NOTE)
    expect(back.settings).not.toContain('offsite')
    const photo = await readFile(join(b.paths.blobs, 'example', `${photoId}.jpg`))
    expect(photo.equals(PHOTO)).toBe(true)
    expect(existsSync(b.paths.restoreMarker)).toBe(false)
  })

  it('refuses a home with data unless replacing, and then keeps a safety snapshot first', async () => {
    const a = await makeHome('a', NOTE)
    const file = await backedUp(a)
    const b = await makeHome('b', 'other-note-0042')
    await expect(restore(input(b, file, a))).rejects.toThrow(/already has data/)
    expect((await readBack(b, b.key)).settings).toContain('other-note-0042')

    const report = await restore({ ...input(b, file, a), replace: true })
    expect(report.safety).toMatch(/-prerestore\.snapshot$/)
    // And the replaced files as they were, kept until the owner deletes them.
    expect(existsSync(join(report.replaced ?? '', 'silas-portals.db'))).toBe(true)
    // The safety snapshot opens with B's old key, which is kept, and holds B's old data.
    const [safety] = await listSnapshots(b.paths.backups, [b.key])
    expect(safety?.manifest?.kind).toBe('prerestore')
    expect((await readBack(b, a.key)).settings).toContain(NOTE)
  })

  it('blocks the home after a cut-off swap, and running restore again finishes it', async () => {
    const a = await makeHome('a', NOTE)
    const file = await backedUp(a)
    const b = await makeHome('b', null)
    const cut: RestoreInput = {
      ...input(b, file, a),
      interrupt: (step) => {
        if (step === 'aside') throw new Error('power cut')
      },
    }
    await expect(restore(cut)).rejects.toThrow('power cut')
    expect(existsSync(b.paths.restoreMarker)).toBe(true)
    await expect(withDatabase(testConfig(b.home), () => Promise.resolve(1))).rejects.toThrow(
      /interrupted/,
    )

    const finished = await restore(input(b, null, null))
    expect(finished.manifest).toBeNull()
    expect(existsSync(b.paths.restoreMarker)).toBe(false)
    expect((await readBack(b, a.key)).secret).toBe(SECRET)
  })

  it('refuses an archive whose manifest names a path outside the staging folder', async () => {
    const a = await makeHome('a', null)
    const manifest = JSON.stringify({
      format: 1,
      kind: 'manual',
      at: '2026-11-06T00:00:00.000Z',
      app: '0.0.0',
      build: 'dev',
      schema: {},
      database: { bytes: 0, sha256: createHash('sha256').digest('hex') },
      blobs: [{ plugin: '..\\..\\escape', id: photoId, type: 'image/jpeg', bytes: 1 }],
    })
    const length = Buffer.alloc(4)
    length.writeUInt32BE(Buffer.byteLength(manifest))
    const file = join(root, 'crafted.snapshot')
    const source = async function* () {
      await Promise.resolve()
      yield Buffer.concat([length, Buffer.from(manifest)])
    }
    await writeSealed({ file, kind: 'snapshot', key: a.key, source: source() })
    await expect(readSnapshot(file, [a.key])).rejects.toThrow(/not one this app knows/)
  })
})

describe('the recovery key', () => {
  it('round-trips, forgives case and look-alike letters, and catches a typo', () => {
    const key = randomBytes(32)
    const text = encodeRecoveryKey(key)
    expect(text).toMatch(/^SP1(-[0-9A-HJKMNP-TV-Z]{4}){14}$/)
    expect(decodeRecoveryKey(text).equals(key)).toBe(true)
    expect(decodeRecoveryKey(` ${text.toLowerCase().replaceAll('0', 'o')} `).equals(key)).toBe(true)
    const at = 9
    const swapped = text.slice(0, at) + (text[at] === 'A' ? 'B' : 'A') + text.slice(at + 1)
    expect(() => decodeRecoveryKey(swapped)).toThrow(/typo/)
  })
})
