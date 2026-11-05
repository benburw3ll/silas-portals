// The Physique plugin on the server: the shadow import of v0.1's folder with parity, the tool in
// v0.1's shape, check-ins and inspiration in write mode, the export a rollback needs, and
// "Judge me" with its consent and its retry without references. Synthetic data only: every
// "photo" is a few random bytes behind an image header, made here.
import { ActionError, type ActionImpl, type AiRequest, type PluginMode } from '@widgetbutler/sdk'
import { fakeContext } from '@widgetbutler/sdk/testing'
import { testDb } from '@widgetbutler/sdk/testing/db'
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CONSENT_VERSION, Dashboard } from '../contract.ts'
import { physiquePlugin } from '../server/index.ts'
import { DEFAULT_PROMPT } from '../server/legacy.ts'

const NOW = new Date('2026-03-05T14:00:00.000Z')
const jpeg = () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...randomBytes(48)])
const png = () =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...randomBytes(48)])
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')

let root: string
let docs: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'wb-physique-'))
  docs = join(root, 'Documents')
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

/** A v0.1 Physique folder with made-up check-ins, written as v0.1's PowerShell would. */
function writeV01() {
  const dir = join(docs, 'Physique')
  for (const d of ['photos', 'inspiration', join('inspiration', 'archive')]) {
    mkdirSync(join(dir, d), { recursive: true })
  }
  const photos = { a: jpeg(), b: jpeg(), c: jpeg() }
  writeFileSync(join(dir, 'photos', '20260301-070000-1.jpg'), photos.a)
  writeFileSync(join(dir, 'photos', '20260301-070000-2.jpg'), photos.b)
  writeFileSync(join(dir, 'photos', '20260304-070000-1.jpg'), photos.c)
  const inspo = { x: png(), y: jpeg(), old: png() }
  writeFileSync(join(dir, 'inspiration', '20260302-090000-1.png'), inspo.x)
  writeFileSync(join(dir, 'inspiration', '20260303-090000-1.jpg'), inspo.y)
  writeFileSync(join(dir, 'inspiration', 'archive', '20260201-090000-1.png'), inspo.old)
  const checkins = [
    {
      date: '2026-02-20',
      weight: null,
      note: 'Start',
      photos: [],
      status: 'reviewed',
      scores: {
        'Shoulders/arms': 7,
        Chest: 6,
        'Back width': 5,
        Midsection: 4,
        Grooming: 6,
        Overall: 6,
      },
      focus: ['Area one', 'Area two', 'Area three'],
    },
    {
      date: '2026-03-01',
      saved_at: '2026-03-01T07:00:00.1234567-06:00',
      weight: 181.4,
      note: 'Week one',
      photos: ['20260301-070000-1.jpg', '20260301-070000-2.jpg'],
      status: 'pending review',
      scores: null,
    },
    {
      date: '2026-03-04',
      saved_at: '2026-03-04T07:00:00.0000000-06:00',
      weight: 180.2,
      note: '',
      // v0.1 may write a lone name as a string.
      photos: '20260304-070000-1.jpg',
      status: 'pending review',
      scores: null,
    },
  ]
  // v0.1 writes with a BOM-less UTF-8, but older files may have one.
  writeFileSync(join(dir, 'checkins.json'), `\uFEFF${JSON.stringify(checkins, null, 4)}`)
  writeFileSync(
    join(dir, 'inspiration.json'),
    JSON.stringify([
      {
        id: '20260302-090000-1',
        file: '20260302-090000-1.png',
        label: 'Look A',
        note: 'shoulders',
        original: 'a.png',
        added_at: '2026-03-02T09:00:00.0000000-06:00',
      },
      {
        id: '20260303-090000-1',
        file: '20260303-090000-1.jpg',
        label: '',
        note: '',
        original: 'b.jpg',
        added_at: '2026-03-03T09:00:00.0000000-06:00',
      },
    ]),
  )
  writeFileSync(join(dir, 'prompt.txt'), 'A synthetic judge prompt.')
  mkdirSync(join(root, 'data', 'physique'), { recursive: true })
  writeFileSync(join(root, 'data', 'physique', 'default-focus.txt'), 'Focus A\r\n\r\nFocus B\r\n')
  return { checkins, photos, inspo }
}

function setup(opts: { unit?: 'kg' | 'lb'; json?: (r: AiRequest) => unknown } = {}) {
  const plugin = physiquePlugin()
  const db = testDb(plugin.migrations)
  const files = new Map<string, Uint8Array>()
  const blobs = new Map<string, Uint8Array>()
  const lines: string[] = []
  const log = (obj: object, msg?: string) => {
    lines.push(JSON.stringify({ obj, msg }))
  }
  let last: ReturnType<typeof fakeContext> | undefined
  const make = (mode: PluginMode) => {
    last = fakeContext({
      now: NOW,
      db,
      mode,
      files,
      blobs,
      legacyRoot: root,
      legacyDocuments: docs,
      log: { debug: log, info: log, warn: log, error: log },
      owner: {
        timeZone: 'America/Chicago',
        units: { weight: opts.unit ?? 'lb', length: 'cm', temperature: 'c' },
      },
      ...(opts.json === undefined ? {} : { json: opts.json }),
    })
    return last
  }
  const action = (name: string): ActionImpl => {
    const found = plugin.actions.find((a) => a.contract.name === name)
    if (found === undefined) throw new Error(name)
    return found
  }
  const call = async (name: string, input: unknown = {}, mode: PluginMode = 'write') => {
    const a = action(name)
    const c = make(mode)
    const out: unknown = await a.run(a.contract.input.parse(input), c.ctx)
    return { out: a.contract.output.parse(out) as Record<string, unknown>, c }
  }
  const dash = async (mode: PluginMode = 'write') =>
    Dashboard.parse((await call('physique.dashboard', {}, mode)).out)
  const job = async (name: string, mode: PluginMode) => {
    const j = plugin.jobs.find((x) => x.name === name)
    if (j === undefined) throw new Error(name)
    const c = make(mode)
    await j.run(c.job)
    return c
  }
  return { plugin, files, blobs, lines, call, dash, job, asked: () => last?.asked ?? [] }
}

describe('shadow mode: v0.1’s folder', () => {
  it('mirrors check-ins, inspiration, images and settings, and matches v0.1', async () => {
    const v01 = writeV01()
    const s = setup()
    const d = await s.dash('shadow')
    expect(d.mode).toBe('shadow')
    expect(d.parity).toMatchObject({ state: 'match', differs: [] })
    expect(d.checkins.map((c) => [c.date, c.weight, c.photos.length, c.status])).toEqual([
      ['2026-02-20', null, 0, 'reviewed'],
      ['2026-03-01', 181.4, 2, 'pending review'],
      ['2026-03-04', 180.2, 1, 'pending review'],
    ])
    expect(d.checkins[0]?.scores).toMatchObject({ Overall: 6, Midsection: 4 })
    expect(d.checkins[1]?.photos.map((p) => p.original)).toEqual([
      sha(v01.photos.a),
      sha(v01.photos.b),
    ])
    expect(d.inspiration.map((e) => [e.id, e.label, e.photo.original])).toEqual([
      ['20260302-090000-1', 'Look A', sha(v01.inspo.x)],
      ['20260303-090000-1', '', sha(v01.inspo.y)],
    ])
    expect(d.defaultFocus).toEqual(['Focus A', 'Focus B'])
    expect(d.prompt).toBe('A synthetic judge prompt.')
    expect(d.defaultPrompt).toBe(DEFAULT_PROMPT)
    expect(d.compare).toBe(true)
    expect(d.consent).toEqual({ given: false, version: CONSENT_VERSION, at: null })
    // Six images kept: three photos, two inspiration, one archived.
    expect(s.blobs.size).toBe(6)
    expect(s.asked()).toEqual([])
  })

  it('imports again only when the folder changed', async () => {
    writeV01()
    const s = setup()
    expect((await s.job('physique.import', 'shadow')).emitted).toHaveLength(1)
    expect((await s.job('physique.import', 'shadow')).emitted).toHaveLength(0)
    writeFileSync(
      join(docs, 'Physique', 'settings.json'),
      '{\r\n    "compare_inspiration":  false\r\n}',
    )
    expect((await s.job('physique.import', 'shadow')).emitted).toHaveLength(1)
    expect((await s.dash('shadow')).compare).toBe(false)
  })

  it('keeps the last import through a half-written file', async () => {
    writeV01()
    const s = setup()
    await s.job('physique.import', 'shadow')
    writeFileSync(join(docs, 'Physique', 'checkins.json'), '[{"date": "2026-')
    expect((await s.job('physique.import', 'shadow')).emitted).toHaveLength(0)
    expect((await s.dash('shadow')).checkins).toHaveLength(3)
  })

  it('says when v0.1 has no check-ins file', async () => {
    const s = setup()
    mkdirSync(join(docs, 'Physique'), { recursive: true })
    writeFileSync(join(docs, 'Physique', 'prompt.txt'), 'x')
    expect((await s.dash('shadow')).parity?.state).toBe('missing')
  })

  it('marks every action that changes something, so core refuses them in shadow mode', () => {
    const { plugin } = setup()
    const mutating = plugin.actions.filter((a) => a.contract.mutates).map((a) => a.contract.name)
    expect(mutating.sort()).toEqual([
      'physique.addCheckin',
      'physique.addInspiration',
      'physique.archiveInspiration',
      'physique.consent',
      'physique.judge',
      'physique.setCompare',
      'physique.setPrompt',
    ])
  })
})

describe('physique.checkins (v0.1’s physique_checkins)', () => {
  it('returns the newest by date with photo counts, never the photos', async () => {
    writeV01()
    const s = setup()
    const { out } = await s.call('physique.checkins', { limit: 2 }, 'shadow')
    expect(out.total).toBe(3)
    expect(out.checkins).toEqual([
      expect.objectContaining({ date: '2026-03-01', photos: 2, weight: 181.4, note: 'Week one' }),
      expect.objectContaining({ date: '2026-03-04', photos: 1 }),
    ])
    expect(JSON.stringify(out)).not.toContain('.jpg')
    expect(
      ((await s.call('physique.checkins', { limit: 0 }, 'shadow')).out.checkins as unknown[])
        .length,
    ).toBe(3)
  })
})

describe('write mode', () => {
  it('saves a check-in with photos and a weight in the owner’s unit, as v0.1 writes it', async () => {
    const s = setup({ unit: 'kg' })
    const original = jpeg()
    const view = jpeg()
    const thumb = jpeg()
    const { out, c } = await s.call('physique.addCheckin', {
      weight: 82.3,
      note: '  synthetic  ',
      photos: [
        { original: b64(original), view: b64(view), thumb: b64(thumb), fileName: 'C:\\x\\p.jpg' },
      ],
    })
    expect(out).toEqual({ index: 0, photos: 1 })
    expect(c.emitted).toHaveLength(1)
    const d = await s.dash()
    expect(d.checkins[0]).toMatchObject({
      date: '2026-03-05',
      weight: 82.3,
      note: 'synthetic',
      status: 'pending review',
      scores: null,
      photos: [
        {
          name: '20260305-080000-1.jpg',
          original: sha(original),
          view: sha(view),
          thumb: sha(thumb),
        },
      ],
    })
    // The export (an owner's folder) has it in v0.1's shape, in lbs.
    const exported = JSON.parse(new TextDecoder().decode(s.files.get('checkins.json'))) as unknown
    expect(exported).toEqual([
      {
        date: '2026-03-05',
        saved_at: '2026-03-05T08:00:00.000-06:00',
        weight: 181.4,
        note: 'synthetic',
        photos: ['20260305-080000-1.jpg'],
        status: 'pending review',
        scores: null,
      },
    ])
    expect(s.files.get('photos/20260305-080000-1.jpg')).toEqual(original)
  })

  it('needs photos or a weight, within v0.1’s limits', async () => {
    const s = setup()
    await expect(s.call('physique.addCheckin', {})).rejects.toMatchObject({ code: 'empty' })
    await expect(s.call('physique.addCheckin', { weight: 40 })).rejects.toMatchObject({
      code: 'out_of_range',
      message: 'Enter a weight in lb (e.g. 192.4)',
    })
    await expect(
      s.call('physique.addCheckin', {
        photos: [{ original: b64(new TextEncoder().encode('not an image')) }],
      }),
    ).rejects.toMatchObject({ code: 'invalid_blob' })
    // Blobs keep MP4 videos for other plugins; Physique still takes photos only.
    const mp4 = new Uint8Array([0, 0, 0, 0x18, ...new TextEncoder().encode('ftypisom'), 0, 0, 2])
    await expect(
      s.call('physique.addCheckin', { photos: [{ original: b64(mp4) }] }),
    ).rejects.toMatchObject({
      code: 'invalid_blob',
      message: 'Only JPEG, PNG, GIF and WebP images can be kept.',
    })
  })

  it('adds and archives inspiration, keeping the archived image', async () => {
    const s = setup()
    const img = png()
    await s.call('physique.addInspiration', {
      label: 'Look B',
      note: 'n',
      images: [{ original: b64(img), fileName: 'look.png' }],
    })
    const d = await s.dash()
    expect(d.inspiration).toEqual([
      expect.objectContaining({ id: '20260305-080000-1', label: 'Look B', note: 'n' }),
    ])
    expect((await s.call('physique.archiveInspiration', { id: '20260305-080000-1' })).out).toEqual({
      archived: true,
    })
    expect((await s.dash()).inspiration).toEqual([])
    expect(s.files.get('inspiration/archive/20260305-080000-1.png')).toEqual(img)
    expect(JSON.parse(new TextDecoder().decode(s.files.get('inspiration.json')))).toEqual([])
  })

  it('exports exactly what v0.1 had, for a rollback', async () => {
    const v01 = writeV01()
    const s = setup()
    await s.job('physique.import', 'shadow')
    await s.job('physique.export', 'write')
    const read = (p: string) => JSON.parse(new TextDecoder().decode(s.files.get(p))) as unknown
    expect(read('checkins.json')).toEqual(v01.checkins)
    expect(read('inspiration.json')).toHaveLength(2)
    expect(new TextDecoder().decode(s.files.get('prompt.txt'))).toBe('A synthetic judge prompt.')
    expect(s.files.has('settings.json')).toBe(false)
    expect(s.files.get('photos/20260304-070000-1.jpg')).toEqual(v01.photos.c)
    expect(s.files.get('inspiration/archive/20260201-090000-1.png')).toEqual(v01.inspo.old)
  })
})

describe('Judge me', () => {
  const reply = (scores: Record<string, number>) => ({
    scores: {
      shoulders_arms: 7,
      chest: 6,
      back_width: 5,
      midsection: 4,
      grooming: 6,
      overall: 6,
      ...scores,
    },
    physique_notes: ['Note one.'],
    grooming: ['Groom one.'],
    fashion: ['Fit one.'],
    priorities: ['P1', 'P2', 'P3', 'P4'],
    vs_inspiration: ['Close to A.'],
  })
  const images = (r: AiRequest | undefined) =>
    (r?.messages[0]?.content as { type: string }[] | undefined)?.filter((p) => p.type === 'image')
      .length

  async function ready(json: (r: AiRequest) => unknown, opts: { consent?: boolean } = {}) {
    writeV01()
    const s = setup({ json })
    await s.job('physique.import', 'shadow')
    if (opts.consent !== false) await s.call('physique.consent', { given: true })
    return s
  }

  it('refuses until the owner has agreed to send photos', async () => {
    const s = await ready(() => reply({}), { consent: false })
    await expect(s.call('physique.judge', { index: 1 })).rejects.toMatchObject({
      code: 'consent_required',
      status: 409,
    })
    expect(s.asked()).toEqual([])
  })

  it('sends the photos and the newest references, then saves the scores, focus and advice', async () => {
    const s = await ready(() => reply({ overall: 10.5, chest: 6.25 }))
    const { out, c } = await s.call('physique.judge', { index: 1 })
    expect(out).toMatchObject({ model: 'claude-sonnet-5-5', refsUsed: 2, refNote: null })
    const req = c.asked[0]
    expect(req).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'medium', maxTokens: 8000 })
    expect(req?.system).toMatch(/^A synthetic judge prompt\.\n\n/)
    expect(req?.system).toContain('vs_inspiration (3-6 items)')
    // 2 photos + 2 references.
    expect(images(req)).toBe(4)
    expect(JSON.stringify(req?.messages)).toContain(
      'REFERENCE image 2 (target look, NOT me): Look A - I like: shoulders',
    )

    const judged = (await s.dash()).checkins[1]
    expect(judged).toMatchObject({
      status: 'reviewed',
      scores: { Overall: 10, Chest: 6.2, Midsection: 4 },
      focus: ['P1', 'P2', 'P3'],
      advice: { refs_used: 2, ref_note: null, vs_inspiration: ['Close to A.'] },
      model: 'claude-sonnet-5-5',
    })
    expect(judged?.judgedAt).toBe('2026-03-05T08:00:00.000-06:00')
  })

  it('judges again without the references when Claude declines them', async () => {
    const s = await ready((r) => {
      if (JSON.stringify(r.messages).includes('REFERENCE')) {
        throw new ActionError('ai_declined', 'Claude declined to answer this request.', 422)
      }
      return reply({})
    })
    const { out, c } = await s.call('physique.judge', { index: 1 })
    expect(c.asked).toHaveLength(2)
    expect(images(c.asked[1])).toBe(2)
    expect(out.refsUsed).toBe(0)
    expect(out.refNote).toMatch(/^The AI refused with the reference images/)
    expect((await s.dash()).checkins[1]?.advice?.vs_inspiration).toEqual([])
  })

  it('sends no references with Compare off, and nothing for a check-in without photos', async () => {
    const s = await ready(() => reply({}))
    await s.call('physique.setCompare', { on: false })
    const { c } = await s.call('physique.judge', { index: 2 })
    expect(images(c.asked[0])).toBe(1)
    await expect(s.call('physique.judge', { index: 0 })).rejects.toMatchObject({
      code: 'no_photos',
    })
  })

  it('can be withdrawn', async () => {
    const s = await ready(() => reply({}))
    await s.call('physique.consent', { given: false })
    expect((await s.dash()).consent.given).toBe(false)
    await expect(s.call('physique.judge', { index: 1 })).rejects.toMatchObject({
      code: 'consent_required',
    })
  })

  it('keeps notes, prompts and advice out of the logs', async () => {
    const s = await ready(() => reply({}))
    await s.call('physique.judge', { index: 1 })
    await s.call('physique.addCheckin', { weight: 180, note: 'private synthetic note' })
    const text = s.lines.join('\n')
    expect(text).not.toMatch(/private synthetic note|synthetic judge prompt|Note one|Look A/)
  })
})
