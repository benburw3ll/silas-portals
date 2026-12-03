// The Physique plugin on the server: the tool in v0.1's shape, check-ins and inspiration, the
// export, and "Judge me" with its retry without references. Synthetic data only:
// every "photo" is a few random bytes behind an image header, made here.
import { ActionError, type ActionImpl, type AiRequest, type PluginDb } from '@silas/sdk'
import { fakeContext, type FakeTimeline } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { createHash, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { Dashboard } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { joinedNote, physiquePlugin } from '../server/index.ts'
import { checkins, files, inspiration, settings } from '../server/schema.ts'

const NOW = new Date('2026-03-05T14:00:00.000Z')
const jpeg = () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...randomBytes(48)])
const png = () =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...randomBytes(48)])
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')

/** Made-up check-ins, inspiration and images, in the tables and blobs as the plugin keeps them. */
async function seed(db: PluginDb, blobs: Map<string, Uint8Array>) {
  const photos = { a: jpeg(), b: jpeg(), c: jpeg() }
  const inspo = { x: png(), y: jpeg(), old: png() }
  const images: [string, Uint8Array][] = [
    ['photos/20260301-070000-1.jpg', photos.a],
    ['photos/20260301-070000-2.jpg', photos.b],
    ['photos/20260304-070000-1.jpg', photos.c],
    ['inspiration/20260302-090000-1.png', inspo.x],
    ['inspiration/20260303-090000-1.jpg', inspo.y],
    ['inspiration/archive/20260201-090000-1.png', inspo.old],
  ]
  for (const [path, bytes] of images) {
    blobs.set(sha(bytes), bytes)
    await db.insert(files).values({ path, original: sha(bytes), view: null, thumb: null })
  }
  const checkinList = [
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
      saved_at: '2026-03-01T07:00:00.1234567+01:00',
      weight: 181.4,
      note: 'Week one',
      photos: ['20260301-070000-1.jpg', '20260301-070000-2.jpg'],
      status: 'pending review',
      scores: null,
    },
    {
      date: '2026-03-04',
      saved_at: '2026-03-04T07:00:00.0000000+01:00',
      weight: 180.2,
      note: '',
      // v0.1 may have written a lone name as a string.
      photos: '20260304-070000-1.jpg',
      status: 'pending review',
      scores: null,
    },
  ]
  await db.insert(checkins).values(checkinList.map((e, ord) => ({ ord, data: JSON.stringify(e) })))
  const inspirationList = [
    {
      id: '20260302-090000-1',
      file: '20260302-090000-1.png',
      label: 'Look A',
      note: 'shoulders',
      original: 'a.png',
      added_at: '2026-03-02T09:00:00.0000000+01:00',
    },
    {
      id: '20260303-090000-1',
      file: '20260303-090000-1.jpg',
      label: '',
      note: '',
      original: 'b.jpg',
      added_at: '2026-03-03T09:00:00.0000000+01:00',
    },
  ]
  await db
    .insert(inspiration)
    .values(inspirationList.map((e, ord) => ({ ord, data: JSON.stringify(e) })))
  await db.insert(settings).values({
    id: 1,
    prompt: 'A synthetic judge prompt.',
    defaultFocus: JSON.stringify(['Focus A', 'Focus B']),
  })
  return { checkins: checkinList, photos, inspo }
}

function setup(
  opts: {
    unit?: 'kg' | 'lb'
    json?: (r: AiRequest) => unknown
    wants?: Record<string, unknown>
  } = {},
) {
  const plugin = physiquePlugin()
  const db = testDb(plugin.migrations)
  const exported = new Map<string, Uint8Array>()
  const blobs = new Map<string, Uint8Array>()
  const lines: string[] = []
  const log = (obj: object, msg?: string) => {
    lines.push(JSON.stringify({ obj, msg }))
  }
  let last: ReturnType<typeof fakeContext> | undefined
  // One timeline for every context, as core keeps one per home (#105).
  let timeline: FakeTimeline | undefined
  const make = (now: Date = NOW) => {
    last = fakeContext({
      now,
      db,
      manifest,
      ...(timeline === undefined ? {} : { timeline }),
      files: exported,
      blobs,
      log: { debug: log, info: log, warn: log, error: log },
      owner: {
        timeZone: 'Europe/Madrid',
        units: { weight: opts.unit ?? 'lb', length: 'cm', temperature: 'c' },
      },
      ...(opts.json === undefined ? {} : { json: opts.json }),
      ...(opts.wants === undefined ? {} : { wants: opts.wants }),
    })
    timeline ??= last.timeline
    return last
  }
  const action = (name: string): ActionImpl => {
    const found = plugin.actions.find((a) => a.contract.name === name)
    if (found === undefined) throw new Error(name)
    return found
  }
  const call = async (name: string, input: unknown = {}) => {
    const a = action(name)
    const c = make()
    const out: unknown = await a.run(a.contract.input.parse(input), c.ctx)
    return { out: a.contract.output.parse(out) as Record<string, unknown>, c }
  }
  const dash = async () => Dashboard.parse((await call('physique.dashboard')).out)
  const job = async (name: string) => {
    const j = plugin.jobs.find((x) => x.name === name)
    if (j === undefined) throw new Error(name)
    const c = make()
    await j.run(c.job)
    return c
  }
  return {
    plugin,
    make,
    files: exported,
    blobs,
    lines,
    call,
    dash,
    job,
    seed: () => seed(db, blobs),
    asked: () => last?.asked ?? [],
  }
}

describe('the dashboard', () => {
  it('shows check-ins, inspiration and settings from the tables and blobs', async () => {
    const s = setup()
    const v01 = await s.seed()
    const d = await s.dash()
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
    expect(d.compare).toBe(true)
  })
})

describe('physique.checkins (v0.1’s physique_checkins)', () => {
  it('returns the newest by date with photo counts, never the photos', async () => {
    const s = setup()
    await s.seed()
    const { out } = await s.call('physique.checkins', { limit: 2 })
    expect(out.total).toBe(3)
    expect(out.checkins).toEqual([
      expect.objectContaining({ date: '2026-03-01', photos: 2, weight: 181.4, note: 'Week one' }),
      expect.objectContaining({ date: '2026-03-04', photos: 1 }),
    ])
    expect(JSON.stringify(out)).not.toContain('.jpg')
    expect(
      ((await s.call('physique.checkins', { limit: 0 })).out.checkins as unknown[]).length,
    ).toBe(3)
  })
})

describe('the shared timeline (#105)', () => {
  const moment = (day: string, at: string) => ({
    kind: 'checkin',
    subject: '',
    at,
    day,
    value: null,
    unit: null,
  })

  it('puts a check-in on its day at its time, never a candid photo, and backfills the rest the same twice', async () => {
    const s = setup()
    await s.seed()
    const { c } = await s.call('physique.addCheckin', { weight: 181, note: 'synthetic note' })
    expect(c.timeline.events).toEqual([moment('2026-03-05', '2026-03-05T14:00:00.000Z')])
    await s.call('physique.addCheckin', { weight: 181, kind: 'candid' })
    expect(c.timeline.events).toHaveLength(1)
    expect(c.timeline.metrics).toEqual([])

    const hook = s.plugin.timeline
    if (hook === null) throw new Error('no timeline hook')
    await hook.backfill(s.make().ctx, {})
    const once = c.timeline.events
    await hook.backfill(s.make().ctx, {})
    expect(c.timeline.events).toEqual(once)
    // v0.1's entry with no saved_at is placed at noon of its day in the owner's zone.
    expect(once).toEqual([
      moment('2026-02-20', '2026-02-20T11:00:00.000Z'),
      moment('2026-03-01', '2026-03-01T06:00:00.123Z'),
      moment('2026-03-04', '2026-03-04T06:00:00.000Z'),
      moment('2026-03-05', '2026-03-05T14:00:00.000Z'),
    ])
    expect(JSON.stringify(once)).not.toMatch(/synthetic|Week one|181/)
  })
})

describe('check-ins and inspiration', () => {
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
    expect(out).toEqual({ index: 0, photos: 1, kind: 'checkin' })
    expect(c.emitted.map((e) => e.topic)).toEqual(['physique.updated', 'physique.checkedIn'])
    expect(c.emitted[1]?.payload).toEqual({
      index: 0,
      day: '2026-03-05',
      photos: 1,
      withWeight: true,
      at: NOW.toISOString(),
    })
    const d = await s.dash()
    expect(d.checkins[0]).toMatchObject({
      date: '2026-03-05',
      weight: 82.3,
      note: 'synthetic',
      status: 'pending review',
      scores: null,
      photos: [
        {
          name: '20260305-150000-1.jpg',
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
        saved_at: '2026-03-05T15:00:00.000+01:00',
        kind: 'checkin',
        weight: 181.4,
        note: 'synthetic',
        photos: ['20260305-150000-1.jpg'],
        status: 'pending review',
        scores: null,
      },
    ])
    expect(s.files.get('photos/20260305-150000-1.jpg')).toEqual(original)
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
      expect.objectContaining({ id: '20260305-150000-1', label: 'Look B', note: 'n' }),
    ])
    expect((await s.call('physique.archiveInspiration', { id: '20260305-150000-1' })).out).toEqual({
      archived: true,
    })
    expect((await s.dash()).inspiration).toEqual([])
    expect(s.files.get('inspiration/archive/20260305-150000-1.png')).toEqual(img)
    expect(JSON.parse(new TextDecoder().decode(s.files.get('inspiration.json')))).toEqual([])
  })

  it('exports everything in v0.1’s layout', async () => {
    const s = setup()
    const v01 = await s.seed()
    await s.job('physique.export')
    const read = (p: string) => JSON.parse(new TextDecoder().decode(s.files.get(p))) as unknown
    expect(read('checkins.json')).toEqual(v01.checkins)
    expect(read('inspiration.json')).toHaveLength(2)
    expect(new TextDecoder().decode(s.files.get('prompt.txt'))).toBe('A synthetic judge prompt.')
    expect(s.files.has('settings.json')).toBe(false)
    expect(s.files.get('photos/20260304-070000-1.jpg')).toEqual(v01.photos.c)
    expect(s.files.get('inspiration/archive/20260201-090000-1.png')).toEqual(v01.inspo.old)
  })
})

/** Claude's made-up answer to a judge. */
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

describe('Judge me', () => {
  const images = (r: AiRequest | undefined) =>
    (r?.messages[0]?.content as { type: string }[] | undefined)?.filter((p) => p.type === 'image')
      .length

  async function ready(json: (r: AiRequest) => unknown) {
    const s = setup({ json })
    await s.seed()
    return s
  }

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
    expect(judged?.judgedAt).toBe('2026-03-05T15:00:00.000+01:00')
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

  it('keeps notes, prompts and advice out of the logs', async () => {
    const s = await ready(() => reply({}))
    await s.call('physique.judge', { index: 1 })
    await s.call('physique.addCheckin', { weight: 180, note: 'private synthetic note' })
    const text = s.lines.join('\n')
    expect(text).not.toMatch(/private synthetic note|synthetic judge prompt|Note one|Look A/)
  })
})

describe('a photo from a door (#211, #677)', () => {
  const MINUTE = 60_000
  const NEXT_DAY = new Date(NOW.getTime() + 24 * 60 * MINUTE)

  /** The physique command's photo handler, and a door that claims and runs one photo at a time. */
  function door(opts: Parameters<typeof setup>[0] = {}) {
    const s = setup(opts)
    const handler = s.plugin.commands.find((c) => c.command === 'physique')?.photo
    if (handler === undefined) throw new Error('physique takes no photos')
    const sent = (caption: string, data = jpeg()) => ({
      mediaType: 'image/jpeg' as const,
      data,
      width: 800,
      height: 600,
      caption,
    })
    let clock = NOW.getTime()
    /** One captioned photo, a minute after the last one unless `at` says when. */
    const send = async (caption: string, at?: Date) => {
      clock = at?.getTime() ?? clock + MINUTE
      const c = s.make(new Date(clock))
      const photo = sent(caption)
      const note = await handler.claim(photo, c.ctx)
      if (note === null) throw new Error('not claimed')
      const { text, buttons } = await handler.run(note, photo, c.ctx)
      return { text, buttons, data: photo.data, emitted: c.emitted }
    }
    const photoCounts = async () => (await s.dash()).checkins.map((x) => x.photos.length)
    const command = s.plugin.commands.find((c) => c.command === 'physique')
    if (command === undefined) throw new Error('no physique command')
    /** `/physique <arg>` typed, or a button pressed, as core runs it. */
    const typed = async (arg: string, ctx = s.make().ctx) => await command.run(arg, ctx)
    return { ...s, handler, sent, send, photoCounts, command, typed }
  }

  it('leaves a photo with no caption to Photos, and takes one by its check-in words (#766)', async () => {
    const s = door()
    const data = jpeg()
    const { ctx } = s.make()
    expect(await s.handler.claim(s.sent('  ', data), ctx)).toBeNull()
    expect(await s.handler.claim(s.sent('how is my physique?', data), ctx)).toBeNull()
    expect(await s.handler.claim(s.sent('Physique check-in', data), ctx)).toBe('check-in')
    const note = await s.handler.claim(s.sent('this is my weekly  Check In', data), ctx)
    expect(note).toBe('this is my weekly Check In')
    const reply = await s.handler.run(note ?? '', s.sent('this is my weekly Check In', data), ctx)
    expect(reply.text).toMatch(
      /^Saved as this week's check-in. Photo 1 of a new check-in for today/,
    )
    const d = await s.dash()
    expect(d.checkins[0]).toMatchObject({
      note: 'this is my weekly Check In',
      photos: [{ original: sha(data) }],
    })
  })

  it('claims a photo captioned "physique" as a check-in, and leaves one with other words alone', async () => {
    const s = door()
    const data = jpeg()
    const { ctx } = s.make()
    expect(await s.handler.claim(s.sent('what is this?', data), ctx)).toBeNull()
    const note = await s.handler.claim(s.sent('Physique  synthetic note', data), ctx)
    expect(note).toBe('synthetic note')
    const reply = await s.handler.run(note ?? '', s.sent('Physique  synthetic note', data), ctx)
    expect(reply.text).toMatch(
      /^Saved as this week's check-in. Photo 1 of a new check-in for today \(up to 6 are judged\)/,
    )
    const d = await s.dash()
    expect(d.checkins[0]).toMatchObject({
      note: 'synthetic note',
      weight: null,
      photos: [{ original: sha(data) }],
    })
    expect(s.blobs.get(sha(data))).toEqual(data)
  })

  it('makes one check-in of three photos on one day, saying photo 1, 2 and 3', async () => {
    const s = door()
    const sent = [
      await s.send('physique synthetic note'),
      await s.send('physique'),
      // Late the same day, in the owner's zone (23:00 in Madrid).
      await s.send('physique', new Date(NOW.getTime() + 8 * 60 * MINUTE)),
    ]
    expect(sent[0]?.text).toMatch(
      /^Saved as this week's check-in. Photo 1 of a new check-in for today/,
    )
    expect(sent[1]?.text).toMatch(
      /^Saved as this week's check-in. Photo 2 in today's check-in \(up to 6 are judged\)\. Open/,
    )
    expect(sent[2]?.text).toMatch(/^Saved as this week's check-in. Photo 3 in today's check-in/)

    const d = await s.dash()
    expect(d.checkins).toHaveLength(1)
    expect(d.checkins[0]?.note).toBe('synthetic note')
    expect(d.checkins[0]?.photos.map((p) => p.original)).toEqual(sent.map((x) => sha(x.data)))
    const tool = (await s.call('physique.checkins')).out.checkins as Record<string, unknown>[]
    expect(tool[0]).toMatchObject({ via: 'message', photos: 3 })

    // physique.checkedIn once, for the new check-in; physique.updated for every photo.
    const topics = sent.flatMap((x) => x.emitted.map((e) => e.topic))
    expect(topics.filter((t) => t === 'physique.checkedIn')).toHaveLength(1)
    expect(topics.filter((t) => t === 'physique.updated')).toHaveLength(3)
    expect(sent[0]?.emitted.find((e) => e.topic === 'physique.checkedIn')?.payload).toMatchObject({
      index: 0,
      photos: 1,
    })
  })

  it('starts a new check-in on the next day, after a judgement, and after 6 photos', async () => {
    const s = door({ json: () => reply({}) })
    await s.send('physique')
    const nextDay = await s.send('physique', NEXT_DAY)
    expect(nextDay.text).toMatch(
      /^Saved as this week's check-in. Photo 1 of a new check-in for today/,
    )
    expect(nextDay.emitted.map((e) => e.topic)).toContain('physique.checkedIn')

    await s.call('physique.judge', { index: 1 })
    const afterJudge = await s.send('physique')
    expect(afterJudge.text).toMatch(
      /^Saved as this week's check-in. Photo 1 of a new check-in for today/,
    )
    expect(await s.photoCounts()).toEqual([1, 1, 1])

    for (let n = 2; n <= 6; n++) expect((await s.send('physique')).text).toContain(`Photo ${n} in`)
    const seventh = await s.send('physique')
    expect(seventh.text).toMatch(
      /^Saved as this week's check-in. Photo 1 of a new check-in for today: the last one has 6 photos/,
    )
    expect(await s.photoCounts()).toEqual([1, 1, 6, 1])
    // The judged check-in kept its one photo and its scores.
    const judged = (await s.dash()).checkins[1]
    expect(judged).toMatchObject({ status: 'reviewed', scores: { Overall: 6 }, photos: [{}] })
    expect(judged?.judgedAt).not.toBeNull()
  })

  it('never joins a check-in from the widget', async () => {
    const s = door()
    await s.call('physique.addCheckin', { note: '', photos: [{ original: b64(jpeg()) }] })
    expect((await s.send('physique')).text).toMatch(
      /^Saved as this week's check-in. Photo 1 of a new check-in/,
    )
    expect(await s.photoCounts()).toEqual([1, 1])
    const tool = (await s.call('physique.checkins')).out.checkins as Record<string, unknown>[]
    expect(tool[0]).not.toHaveProperty('via')
  })

  describe('a check-in, a candid photo and the appearance check (#682)', () => {
    // NOW is a Thursday in the owner's zone; NEXT_DAY a Friday. The day is a synthetic setting.
    const ON_THURSDAY = { wants: { checkInDay: 'thu' } }
    const topics = (x: { emitted: { topic: string }[] }) => x.emitted.map((e) => e.topic)
    const kinds = async (s: ReturnType<typeof door>) => (await s.dash()).checkins.map((c) => c.kind)

    it('saves "physique" as a check-in on the check-in day and as candid on another', async () => {
      const s = door(ON_THURSDAY)
      const onDay = await s.send('physique')
      expect(onDay.text).toMatch(/^Saved as this week's check-in\. /)
      expect(topics(onDay)).toEqual(['physique.updated', 'physique.checkedIn'])
      const offDay = await s.send('physique', NEXT_DAY)
      expect(offDay.text).toMatch(/^Saved as a candid photo\. Photo 1 of a new candid entry/)
      expect(topics(offDay)).toEqual(['physique.updated'])
      expect(await kinds(s)).toEqual(['checkin', 'candid'])
      expect((await s.dash()).todayKind).toBe('checkin')
    })

    it('takes "candid" and "check in" at their word on any day', async () => {
      const s = door(ON_THURSDAY)
      expect(await s.handler.claim(s.sent('candid'), s.make().ctx)).toBe('candid')
      expect((await s.send('candid at lunch')).text).toMatch(/^Saved as a candid photo\./)
      const friday = await s.send('my check in', NEXT_DAY)
      expect(friday.text).toMatch(/^Saved as this week's check-in\./)
      expect(topics(friday)).toContain('physique.checkedIn')
      expect(await kinds(s)).toEqual(['candid', 'checkin'])
    })

    it('saves a candid photo whose caption asks something, and hands the question on (#1120)', async () => {
      const s = door(ON_THURSDAY)
      const { ctx } = s.make()
      const run = async (caption: string) => {
        const photo = s.sent(caption)
        const note = await s.handler.claim(photo, ctx)
        return note === null ? null : await s.handler.run(note, photo, ctx)
      }
      // Saved as candid either way, with or without the question mark, and Silas is asked too.
      for (const caption of ['candid, what should I change', 'candid update: what next?']) {
        const reply = await run(caption)
        expect(reply?.text).toMatch(/^Saved as a candid photo\./)
        expect(reply?.ask).toBe(true)
      }
      // A note asks nothing, so no AI is spent on it.
      expect((await run('candid at lunch'))?.ask).toBeUndefined()
      expect((await run('check in after legs'))?.ask).toBeUndefined()
      expect((await run('physique is looking lean'))?.ask).toBeUndefined()
      // A question that names neither candid nor a check-in is Silas's alone.
      expect(await run('how is my physique?')).toBeNull()
      expect(await run('physique, how am I doing')).toBeNull()
      expect(await kinds(s)).toEqual(['candid', 'checkin'])
    })

    it('saves every "physique" photo as a check-in with no check-in day set', async () => {
      const s = door()
      expect(topics(await s.send('physique', NEXT_DAY))).toContain('physique.checkedIn')
      expect(await kinds(s)).toEqual(['checkin'])
    })

    it('keeps the kinds apart on one day, and counts only the check-in as the week’s', async () => {
      const s = door(ON_THURSDAY)
      await s.send('physique')
      await s.send('candid')
      await s.send('candid')
      await s.send('physique')
      expect(await kinds(s)).toEqual(['checkin', 'candid'])
      expect(await s.photoCounts()).toEqual([2, 2])
      const progress = (await s.call('physique.progress')).out as {
        weeks: { checkin: number | null; photos: number }[]
      }
      expect(progress.weeks[0]).toMatchObject({ checkin: 0, photos: 2 })
    })

    it('reads an entry saved before kinds as a check-in', async () => {
      const s = setup()
      await s.seed()
      expect((await s.dash()).checkins.map((c) => c.kind)).toEqual([
        'checkin',
        'checkin',
        'checkin',
      ])
      const tool = (await s.call('physique.checkins')).out.checkins as Record<string, unknown>[]
      expect(tool.map((c) => c.kind)).toEqual(['checkin', 'checkin', 'checkin'])
    })

    it('saves the kind physique.addCheckin names, else the day’s', async () => {
      const s = setup(ON_THURSDAY)
      const photos = [{ original: b64(jpeg()) }]
      const named = await s.call('physique.addCheckin', { photos, kind: 'candid' })
      expect(named.out).toMatchObject({ kind: 'candid' })
      expect(named.c.emitted.map((e) => e.topic)).toEqual(['physique.updated'])
      const picked = await s.call('physique.addCheckin', { photos })
      expect(picked.out).toMatchObject({ kind: 'checkin' })
      expect(picked.c.emitted.map((e) => e.topic)).toContain('physique.checkedIn')
      expect((await s.dash()).checkins.map((c) => c.kind)).toEqual(['candid', 'checkin'])
    })

    it('says a check-in or a candid photo in the daily line', async () => {
      const s = door(ON_THURSDAY)
      await s.send('candid')
      const line = async () => await s.plugin.knows?.dailyLine('2026-03-05', s.make().ctx)
      expect(await line()).toBe('Candid photo.')
      await s.send('check in')
      expect(await line()).toBe('Checked in. Candid photo.')
    })
  })

  it('adds a note on a new line unless the note already ends with that line', () => {
    expect(joinedNote('', ' first ')).toBe('first')
    expect(joinedNote('after the session', 'session')).toBe('after the session\nsession')
    expect(joinedNote('first\nsecond', 'second')).toBe('first\nsecond')
    expect(joinedNote('first', '')).toBe('first')
  })

  it('appends a later note once, and keeps notes out of the logs', async () => {
    const s = door()
    await s.send('physique first synthetic note')
    // An album's photos all carry the first photo's caption.
    await s.send('physique first synthetic note')
    await s.send('physique second synthetic note')
    await s.send('physique second synthetic note')
    await s.send('physique')
    expect((await s.dash()).checkins[0]?.note).toBe('first synthetic note\nsecond synthetic note')
    const text = s.lines.join('\n')
    expect(text).toContain('door photo saved')
    expect(text).not.toMatch(/synthetic note/)
  })

  describe('judged by message (#679)', () => {
    const images = (r: AiRequest | undefined) =>
      (r?.messages[0]?.content as { type: string }[] | undefined)?.filter((p) => p.type === 'image')
        .length
    /** What core runs for a press: the button's command without "/physique ". */
    const argOf = (command: string | undefined) => (command ?? '').replace(/^\/physique\s*/, '')

    it('judges a door photo’s check-in once from its button, then answers the saved scores', async () => {
      const s = door({ json: () => reply({ overall: 7.5 }) })
      const first = await s.send('physique')
      await s.send('physique')
      const button = first.buttons?.[0]?.[0]
      expect(first.buttons).toEqual([
        [{ text: 'Judge this check-in', command: '/physique judge 0' }],
      ])
      expect(Buffer.byteLength(button?.command ?? '')).toBeLessThan(40)

      const press = s.make()
      const out = await s.typed(argOf(button?.command), press.ctx)
      expect(press.asked).toHaveLength(1)
      expect(images(press.asked[0])).toBe(2)
      expect(out.text).toBe(
        [
          'Check-in of 2026-03-05 judged.',
          '**Overall: 7.5/10**',
          'Shoulders/arms 7 · Chest 6 · Back width 5 · Midsection 4 · Grooming 6',
          '**Top priorities**',
          '- P1',
          '- P2',
          '- P3',
        ].join('\n'),
      )
      expect((await s.dash()).checkins[0]).toMatchObject({ status: 'reviewed', photos: [{}, {}] })

      const again = s.make()
      const second = await s.typed(argOf(button?.command), again.ctx)
      expect(again.asked).toEqual([])
      expect(second.text).toMatch(/^Check-in of 2026-03-05 was judged already\. .*Judge me/)
      expect(second.text).toContain('**Overall: 7.5/10**')
      // Logs carry states and costs, never scores or priorities.
      expect(s.lines.join('\n')).not.toMatch(/P1|7\.5|Overall/)
    })

    it('judges today’s newest check-in with photos when /physique judge is typed', async () => {
      const s = door({ json: () => reply({}) })
      await s.send('physique', new Date(NOW.getTime() - 24 * 60 * MINUTE))
      await s.send('physique', NOW)
      await s.call('physique.addCheckin', { weight: 180, note: '' })
      const out = await s.typed('judge')
      expect(out.text).toMatch(/^Check-in of 2026-03-05 judged\./)
      expect((await s.dash()).checkins.map((c) => c.status)).toEqual([
        'pending review',
        'reviewed',
        'pending review',
      ])
    })

    it('answers one line with no AI call when there is nothing to judge', async () => {
      const s = door({ json: () => reply({}) })
      const nothing = s.make()
      expect((await s.typed('judge', nothing.ctx)).text).toBe(
        'Nothing to judge yet: send a progress photo first.',
      )
      expect((await s.typed('judge 7', nothing.ctx)).text).toMatch(/^Nothing to judge yet/)
      expect(nothing.asked).toEqual([])
    })

    it('answers a cap or a refusal in its line and saves nothing on the check-in', async () => {
      let refusal: ActionError = new ActionError('ai_declined', 'Declined.', 422)
      const s = door({
        json: () => {
          throw refusal
        },
      })
      await s.send('physique')
      expect((await s.typed('judge 0')).text).toBe(
        '⚠️ Claude declined to judge these photos. Nothing was saved.',
      )
      // Core's AI service refuses over a cap before any call is sent (ADR-0023).
      refusal = new ActionError('ai_cap_reached', 'This would pass the daily AI cap of $1.00.', 429)
      expect((await s.typed('judge 0')).text).toBe('⚠️ This would pass the daily AI cap of $1.00.')
      expect((await s.dash()).checkins[0]).toMatchObject({
        status: 'pending review',
        scores: null,
        judgedAt: null,
      })
    })

    it('keeps a photo that joins during the AI call, and makes no second call for a second press', async () => {
      const s = door({ json: () => reply({}) })
      await s.send('physique')
      const c = s.make()
      const ai = c.ctx.ai
      const other = s.make()
      let meanwhile: { text: string } | undefined
      let widget = ''
      const slow = {
        ...c.ctx,
        ai: {
          ...ai,
          askJson: (async (schema, request) => {
            await s.send('physique')
            meanwhile = await s.typed('judge 0', other.ctx)
            widget = await s.call('physique.judge', { index: 0 }).then(
              () => 'ran',
              (e: unknown) => (e instanceof ActionError ? e.code : 'thrown'),
            )
            return await ai.askJson(schema, request)
          }) as typeof ai.askJson,
        },
      }
      expect((await s.typed('judge 0', slow)).text).toMatch(/judged\./)
      expect(meanwhile?.text).toBe(
        'This check-in is being judged now: its scores come with the first press.',
      )
      expect(c.asked).toHaveLength(1)
      expect(other.asked).toEqual([])
      // The widget's Judge me meanwhile is refused too: one paid call per check-in at a time.
      expect(widget).toBe('judging')
      const d = (await s.dash()).checkins
      expect(d).toHaveLength(1)
      expect(d[0]).toMatchObject({ status: 'reviewed', photos: [{}, {}] })
    })
  })
})
