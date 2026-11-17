// The owner's findings (#505), with synthetic text and generated PNGs only: the admin routes store,
// list, serve and delete a finding and its capture; the body limit and the checks refuse what
// doesn't fit; a capture two findings share stays until the last goes; logs never hold the text;
// and a backup restored onto another home brings a finding and its capture back.
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pino } from 'pino'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fileStore } from '../src/backup/keys.ts'
import { restore } from '../src/backup/restore.ts'
import { runBackup } from '../src/backup/run.ts'
import { writeFolder } from '../src/backup/settings.ts'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { FindingsStore, MAX_CAPTURE_BYTES } from '../src/findings/store.ts'
import { ensureDirs, resolvePaths } from '../src/paths.ts'
import { MAX_FINDING_BODY } from '../src/http/routes/findings.ts'
import { BlobService } from '../src/plugins/blobs.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import { SecretStore } from '../src/secrets/store.ts'
import { pngOf, silentLogger, testApp } from './helpers.ts'

const TEXT = 'Zorbulon widget overlaps the Example Portal orb'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'silas-findings-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const coreFiles = async (blobs: string) =>
  existsSync(join(blobs, 'core')) ? await readdir(join(blobs, 'core')) : []

describe('/v1/findings (#505)', () => {
  it('stores a finding and its capture, lists it without the image, serves it, deletes both', async () => {
    const blobs = join(root, 'blobs')
    const lines: string[] = []
    const log = pino({ level: 'debug' }, { write: (s: string) => void lines.push(s) })
    const t = await testApp({ blobsDir: blobs, log })
    const png = pngOf(4, 3)

    const post = await t.call('POST', '/v1/findings', {
      token: t.admin,
      body: { text: `  ${TEXT}  `, capture: png.toString('base64') },
    })
    expect(post.status).toBe(201)
    const { finding } = (await post.json()) as { finding: { id: number } }
    expect(finding).toMatchObject({ text: TEXT, source: 'hotkey', hasCapture: true })
    expect(await coreFiles(blobs)).toHaveLength(1)

    // Newest first, without the image or its blob id.
    await t.call('POST', '/v1/findings', { token: t.admin, body: { text: 'Second Zorbulon note' } })
    const list = (await (await t.call('GET', '/v1/findings', { token: t.admin })).json()) as {
      findings: Record<string, unknown>[]
    }
    expect(list.findings.map((f) => f.text)).toEqual(['Second Zorbulon note', TEXT])
    expect(Object.keys(list.findings[1] ?? {}).sort()).toEqual(
      ['createdAt', 'hasCapture', 'id', 'source', 'text'].sort(),
    )

    const img = await t.call('GET', `/v1/findings/${String(finding.id)}/capture`, {
      token: t.admin,
    })
    expect(img.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await img.arrayBuffer()).equals(png)).toBe(true)

    const del = await t.call('DELETE', `/v1/findings/${String(finding.id)}`, { token: t.admin })
    expect(del.status).toBe(200)
    expect(await coreFiles(blobs)).toEqual([])
    expect(t.findings.get(finding.id)).toBeNull()
    expect((await t.call('DELETE', '/v1/findings/1', { token: t.admin })).status).toBe(404)
    expect((await t.call('GET', '/v1/findings/2/capture', { token: t.admin })).status).toBe(404)

    // Ids, counts and sizes in the log; never the text or the image.
    const logged = lines.join('')
    expect(logged).toContain('finding saved')
    expect(logged).not.toContain('Zorbulon')
    expect(logged).not.toContain(png.toString('base64').slice(0, 24))
  })

  it('refuses an empty or long text, a capture that is not a PNG, and a body over the limit', async () => {
    const t = await testApp({ blobsDir: join(root, 'blobs') })
    const post = async (body: unknown) =>
      (await t.call('POST', '/v1/findings', { token: t.admin, body })).status
    expect(await post({ text: '   ' })).toBe(400)
    expect(await post({ text: 'x'.repeat(2001) })).toBe(400)
    expect(await post({ text: 'x'.repeat(2000) })).toBe(201)
    expect(await post({ text: TEXT, capture: Buffer.from('not a png').toString('base64') })).toBe(
      400,
    )
    expect(await post({ text: TEXT, capture: '%%%' })).toBe(400)
    expect(await post({ text: TEXT, source: 'telegram' })).toBe(400)
    // Just over 8 MB of capture is refused by the store's check; well over, by the body limit
    // while it streams, or from its Content-Length before any of it is read.
    const over = Buffer.alloc(MAX_CAPTURE_BYTES + 1024, 1).toString('base64')
    const res = await t.call('POST', '/v1/findings', {
      token: t.admin,
      body: { text: TEXT, capture: over },
    })
    expect(await res.json()).toMatchObject({ message: 'The capture is over 8 MB.' })
    const big = Buffer.alloc(MAX_CAPTURE_BYTES + 128 * 1024, 1).toString('base64')
    expect(await post({ text: TEXT, capture: big })).toBe(413)
    const declared = await t.call('POST', '/v1/findings', {
      token: t.admin,
      body: { text: TEXT },
      headers: { 'content-length': String(MAX_FINDING_BODY + 1) },
    })
    expect(declared.status).toBe(413)
    // An empty capture is none.
    expect(await post({ text: 'Zorbulon, no picture', capture: '' })).toBe(201)
    expect(t.findings.list()).toHaveLength(2)
    // The store refuses an oversized capture itself too, whoever calls it.
    await expect(
      t.findings.add({
        text: TEXT,
        source: 'hotkey',
        capture: Buffer.alloc(MAX_CAPTURE_BYTES + 1),
      }),
    ).rejects.toThrow('over 8 MB')
  })

  it('keeps a capture two findings share until the last of them is deleted', async () => {
    const blobs = join(root, 'blobs')
    const store = (await testApp({ blobsDir: blobs })).findings
    const png = pngOf(2, 2, 7)
    const a = await store.add({ text: 'Zorbulon one', source: 'hotkey', capture: png })
    const b = await store.add({ text: 'Zorbulon two', source: 'hotkey', capture: png })
    expect(a.capture).toBe(b.capture)
    expect(await store.delete(a.id)).toBe(true)
    expect(await coreFiles(blobs)).toHaveLength(1)
    expect((await store.capture(b.id))?.length).toBe(png.length)
    expect(await store.delete(b.id)).toBe(true)
    expect(await coreFiles(blobs)).toEqual([])
  })
})

describe('a backup and restore (#505)', () => {
  it('brings a finding and its capture back onto another home', async () => {
    const log = silentLogger()
    const png = pngOf(8, 6, 3)
    const home = async (name: string) => {
      const paths = resolvePaths(join(root, name))
      await ensureDirs(paths)
      const key = randomBytes(32)
      await writeFile(paths.devMasterKey, key.toString('base64'))
      const db = openDatabase(paths.db)
      await migrate(db.sqlite, [CORE_MIGRATIONS])
      const store = new FindingsStore({
        db,
        blobs: new BlobService({ dir: paths.blobs, log }).forCore(),
        log,
      })
      return { paths, key, db, store }
    }

    const a = await home('a')
    // A restore proves the key against a stored value; this one is invented.
    const stored = ['zorbulon', 'glow', '0042'].join('-')
    await (await SecretStore.open(a.db, a.key, new Scrubber())).set('example.note', stored)
    const saved = await a.store.add({ text: TEXT, source: 'hotkey', capture: png })
    const offsite = join(root, 'offsite')
    await mkdir(offsite, { recursive: true })
    await writeFolder(a.db, offsite)
    const run = await runBackup({ db: a.db, paths: a.paths, key: a.key, log }, 'manual')
    a.db.close()
    if (!run.outcome.made) throw new Error('no snapshot made')

    const b = await home('b')
    b.db.close()
    const report = await restore({
      paths: b.paths,
      file: join(offsite, run.outcome.name),
      keys: fileStore(b.paths.home),
      typedKey: () => Promise.resolve(a.key),
      replace: false,
      partial: false,
      migrations: [CORE_MIGRATIONS],
    })
    expect(report.blobs).toBe(1)

    const db = openDatabase(b.paths.db)
    try {
      const store = new FindingsStore({
        db,
        blobs: new BlobService({ dir: b.paths.blobs, log }).forCore(),
        log,
      })
      expect(store.list()).toEqual([expect.objectContaining({ id: saved.id, text: TEXT })])
      expect(Buffer.from((await store.capture(saved.id)) ?? []).equals(png)).toBe(true)
    } finally {
      db.close()
    }
  }, 30_000) // A backup and a restore: room for a busy CI runner, where 5 s ran out.
})
