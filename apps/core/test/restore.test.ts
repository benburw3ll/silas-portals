// The restore drill (ADR-0021, #71, #272), with synthetic data only: a snapshot goes onto a home
// that core has started once (the new machine), with a different master key, and the data, the
// portal files and the secrets come back. Also: a home with data is refused unless replaced, and
// then a safety snapshot comes first; a damaged home is replaced in the default key mode (the
// system key store, faked) and its files kept; a swap cut off half way blocks the home until
// restore finishes it, and finishing is refused when the swap can't have happened; only a passed
// recovery-key check turns doctor's line ✓; an archive naming a path outside the staging folder is
// refused; and the recovery key's form catches a typo. CI also runs this file on Windows.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keyIdOf, writeSealed } from '../src/backup/format.ts'
import { fileStore, keyringStore } from '../src/backup/keys.ts'
import { decodeRecoveryKey, encodeRecoveryKey } from '../src/backup/recovery-key.ts'
import { restore, type RestoreInput } from '../src/backup/restore.ts'
import { runBackup, workDirOf } from '../src/backup/run.ts'
import { writeFolder } from '../src/backup/settings.ts'
import { listSnapshots, readSnapshot } from '../src/backup/snapshot.ts'
import { startCore } from '../src/core.ts'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { listBackups, restoreBackup, verifyBackup } from '../src/ops/backup.ts'
import { withDatabase } from '../src/ops/database.ts'
import { doctor } from '../src/ops/doctor.ts'
import { adoptLegacyHomeForCli, type Keyring } from '../src/ops/legacy-home.ts'
import { checkRecoveryKey, exportRecoveryKey, importRecoveryKey } from '../src/ops/recovery-key.ts'
import { ensureDirs, resolvePaths, type Paths } from '../src/paths.ts'
import { KEYRING_SERVICE, keyringAccount } from '../src/secrets/key-provider.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import { SecretStore } from '../src/secrets/store.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { silentLogger, testConfig } from './helpers.ts'

// Homes, backups and restores with real key derivation: past vitest's 5 seconds on a loaded CI
// runner.
vi.setConfig({ testTimeout: 30_000 })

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

/** A home as the new machine has it: core started once and stopped, with a portal's status row. */
async function startedOnce(name: string): Promise<Home> {
  const home = join(root, name)
  const core = await startCore(testConfig(home), { stdout: false })
  await core.stop('test done')
  const paths = resolvePaths(home)
  const db = new DatabaseSync(paths.db)
  try {
    // The one row of status a portal keeps by itself from its first start, as Ring's does. Ring
    // may have written it already before core stopped (it did once on a busy runner, PR #1058):
    // either way the home has the row, with this value.
    db.prepare(
      "INSERT INTO ring_state (id, connection) VALUES (1, 'needs-setup') " +
        "ON CONFLICT (id) DO UPDATE SET connection = 'needs-setup'",
    ).run()
  } finally {
    db.close()
  }
  const key = Buffer.from((await readFile(paths.devMasterKey, 'utf8')).trim(), 'base64')
  return { home, paths, key }
}

/** Credential Manager stood in for: the system key store's code path, in memory. */
function fakeKeyring(): Keyring & { entries: Map<string, string> } {
  const entries = new Map<string, string>()
  return {
    entries,
    get: (service, account) => Promise.resolve(entries.get(`${service}/${account}`) ?? null),
    set: (service, account, value) => {
      entries.set(`${service}/${account}`, value)
      return Promise.resolve()
    },
  }
}

/** Damages a home's database: garbage that won't open, or a page that fails integrity_check. */
async function damage(paths: Paths, how: 'unopenable' | 'integrity'): Promise<Buffer> {
  for (const s of ['-wal', '-shm']) await rm(paths.db + s, { force: true })
  if (how === 'unopenable') {
    await writeFile(paths.db, Buffer.concat([Buffer.from('not-a-database-'), randomBytes(8192)]))
  } else {
    const db = new DatabaseSync(paths.db)
    const page = Number(
      db
        .prepare("SELECT rootpage FROM sqlite_master WHERE name = 'sqlite_autoindex__migrations_1'")
        .get()?.rootpage,
    )
    const size = Number(db.prepare('PRAGMA page_size').get()?.page_size)
    db.close()
    const bytes = await readFile(paths.db)
    bytes.fill(0x5a, (page - 1) * size + 8, page * size)
    await writeFile(paths.db, bytes)
  }
  return readFile(paths.db)
}

const recoveryText = (h: Home) => encodeRecoveryKey(h.key)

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
  it('brings data, files and secrets back onto a home started once, with no --replace', async () => {
    const a = await makeHome('a', NOTE)
    const file = await backedUp(a)
    // The documented new-machine steps: install, start once, quit, restore.
    const b = await startedOnce('b')
    expect(keyIdOf(b.key)).not.toBe(keyIdOf(a.key))

    const report = await restore(input(b, file, a))
    expect(report).toMatchObject({ secrets: 1, blobs: 1, leftOut: [] })
    expect(report.previousKeyId).toBe(keyIdOf(b.key))
    // Even a home with nothing of the owner's is sealed into a safety snapshot first.
    expect(report.safety).toMatch(/-prerestore\.snapshot$/)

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
    // The command line's list and verify open it too, with the earlier key the keyring keeps.
    const config = testConfig(b.home)
    const listed = (await listBackups(config)).places.flatMap((p) => p.snapshots)
    expect(listed.find((s) => s.name === report.safety)).toMatchObject({
      foreign: false,
      missing: 0,
    })
    await expect(verifyBackup(config, report.safety ?? '')).resolves.toMatchObject({ missing: [] })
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
    // Proven, not assumed: the stored secret opened with the key now in the keyring.
    expect(finished.secrets).toBe(1)
    expect(existsSync(b.paths.restoreMarker)).toBe(false)
    expect((await readBack(b, a.key)).secret).toBe(SECRET)
  })

  it.each(['another home', 'this home'] as const)(
    "refuses to finish a swap that didn't happen (a backup of %s), and puts the key back",
    async (from) => {
      const b = await startedOnce('b')
      const a = from === 'this home' ? b : await makeHome('a', NOTE)
      const file = await backedUp(a)
      const cut: RestoreInput = {
        ...input(b, file, a),
        replace: true,
        interrupt: (step) => {
          if (step === 'keys') throw new Error('power cut')
        },
      }
      await expect(restore(cut)).rejects.toThrow('power cut')
      // The staging folder is lost (deleted by hand), so the restored database never moved in.
      const marker = JSON.parse(await readFile(b.paths.restoreMarker, 'utf8')) as {
        staging: string
      }
      await rm(join(workDirOf(b.paths), marker.staging), { recursive: true, force: true })
      const before = await readFile(b.paths.db)

      await expect(restore(input(b, null, null))).rejects.toThrow(
        /can't be finished.*isn't the one the restore staged/,
      )
      expect(existsSync(b.paths.restoreMarker)).toBe(true)
      expect((await readFile(b.paths.db)).equals(before)).toBe(true)
      // The home's key is the one its database is under again; the backup's stays kept.
      const keys = fileStore(b.home)
      expect((await keys.current())?.equals(b.key)).toBe(true)
      expect((await keys.byId(keyIdOf(a.key)))?.equals(a.key)).toBe(true)
    },
  )

  it.each(['unopenable', 'integrity'] as const)(
    'replaces a home whose database is damaged (%s) in the system key store, keeping its files',
    async (how) => {
      const a = await makeHome('a', NOTE)
      const file = await backedUp(a)
      const b = await makeHome('b', 'other-note-0042')
      const keyring = fakeKeyring()
      keyring.entries.set(`${KEYRING_SERVICE}/${keyringAccount(b.home)}`, b.key.toString('base64'))
      await rm(b.paths.devMasterKey)
      const config = testConfig(b.home, { keyProvider: 'keyring' })
      const damaged = await damage(b.paths, how)

      // The command line's first step doesn't open the database when the key is in place.
      await expect(adoptLegacyHomeForCli(config, keyring)).resolves.toEqual([])
      const report = await restoreBackup(
        config,
        { snapshot: file, replace: true, partial: false, finish: false },
        () => Promise.resolve(recoveryText(a)),
        keyringStore(b.home, keyring),
      )
      expect(report).toMatchObject({ secrets: 1, blobs: 1, safety: null })
      // The damaged database is kept, byte for byte, beside the restored home.
      expect(
        (await readFile(join(report.replaced ?? '', 'silas-portals.db'))).equals(damaged),
      ).toBe(true)
      const keys = keyringStore(b.home, keyring)
      expect((await keys.current())?.equals(a.key)).toBe(true)
      expect((await keys.byId(keyIdOf(b.key)))?.equals(b.key)).toBe(true)
      expect((await readBack(b, a.key)).secret).toBe(SECRET)
    },
  )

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
  it("turns doctor's line ✓ only after a passed check, and imports into the key store", async () => {
    const h = await startedOnce('h')
    const config = testConfig(h.home)
    const line = async () =>
      (await doctor(config, { telegramClient: new FakeTelegramClient(), platform: 'linux' })).find(
        (c) => c.name === 'Recovery key',
      )?.level
    await exportRecoveryKey(config, true)
    expect(await line()).toBe('warn')
    expect(await checkRecoveryKey(config, encodeRecoveryKey(randomBytes(32)))).toMatchObject({
      recorded: false,
    })
    expect(await line()).toBe('warn')
    expect(await checkRecoveryKey(config, recoveryText(h))).toMatchObject({ recorded: true })
    expect(await line()).toBe('ok')

    // A lost Credential Manager entry: import proves the key by the recorded key id, puts it back.
    const keyring = fakeKeyring()
    const keys = keyringStore(h.home, keyring)
    await importRecoveryKey(config, recoveryText(h), keys)
    expect((await keys.current())?.equals(h.key)).toBe(true)
  })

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
