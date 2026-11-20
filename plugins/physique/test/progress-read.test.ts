// The weekly read of body change (#942): what it sends Claude and what it makes of the answer.
// Synthetic data only: made-up check-ins, numbers, and "photos" of random bytes behind a JPEG header.
import type { AiContent, AiRequest, PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { createHash, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { ProgressT } from '../contract.ts'
import { physiquePlugin } from '../server/index.ts'
import { readBodyChange } from '../server/progress-read.ts'
import { checkins, files } from '../server/schema.ts'

const NOW = new Date('2026-03-20T10:00:00.000Z')
const jpeg = () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...randomBytes(48)])
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

/** Three check-ins with photos (one of them none), each photo stored as the plugin keeps it. */
async function seed(db: PluginDb, blobs: Map<string, Uint8Array>) {
  const list = [
    { date: '2026-02-01', photos: ['p0-1.jpg', 'p0-2.jpg'] },
    { date: '2026-03-01', photos: ['p1-1.jpg', 'p1-2.jpg', 'p1-3.jpg'] },
    { date: '2026-03-08', photos: [] },
    { date: '2026-03-16', photos: ['p3-1.jpg', 'p3-2.jpg', 'p3-3.jpg'] },
  ]
  for (const e of list) {
    for (const name of e.photos) {
      const bytes = jpeg()
      blobs.set(sha(bytes), bytes)
      await db
        .insert(files)
        .values({ path: `photos/${name}`, original: sha(bytes), view: null, thumb: null })
    }
  }
  await db
    .insert(checkins)
    .values(list.map((e, ord) => ({ ord, data: JSON.stringify({ ...e, status: 'reviewed' }) })))
}

const progress = (weight: boolean): ProgressT => ({
  unit: 'lb',
  weeks: [
    {
      weekOf: '2026-03-16',
      weight: weight ? 180.4 : null,
      weighIns: weight ? 5 : 0,
      scores: { Chest: 6.5, Midsection: 5 },
      checkin: 3,
      photos: 3,
    },
    { weekOf: '2026-03-09', weight: null, weighIns: 0, scores: null, checkin: 2, photos: 0 },
  ],
  changes: [
    {
      weeks: 4,
      from: '2026-02-16',
      weight: weight ? -3.2 : null,
      weightPerWeek: weight ? -0.8 : null,
      scores: { Chest: 0.5 },
    },
  ],
  line: weight ? 'Synthetic trend line' : '',
  read: null,
  reads: [],
  auto: true,
})

const answer = {
  summary: ' A synthetic summary. ',
  regions: {
    shoulders_arms: { trend: 'better', note: 'Note A' },
    chest: { trend: 'same', note: 'Note B' },
    back_width: { trend: 'unclear', note: 'Note C' },
    midsection: { trend: 'better', note: 'Note D' },
  },
  with_weight: 'Synthetic weight fit',
  confidence: 'medium',
  next: ['One', 'Two', 'Three', 'Four'],
}

async function setup() {
  const db = testDb(physiquePlugin().migrations)
  const blobs = new Map<string, Uint8Array>()
  await seed(db, blobs)
  const asked: AiRequest[] = []
  const { ctx } = fakeContext({
    now: NOW,
    db,
    blobs,
    json: (r) => {
      asked.push(r)
      return answer
    },
  })
  return { ctx, asked }
}

const parts = (r: AiRequest | undefined) => (r?.messages[0]?.content ?? []) as AiContent[]
const texts = (r: AiRequest | undefined) =>
  parts(r).flatMap((p) => (p.type === 'text' ? [p.text] : []))

describe('the weekly read of body change', () => {
  it('sends now first, then the earlier photos with their dates, and parses the answer', async () => {
    const { ctx, asked } = await setup()
    const { read, usd } = await readBodyChange(ctx, {
      weekOf: '2026-03-16',
      now: 3,
      earlier: [1, 0],
      progress: progress(true),
    })
    const req = asked[0]
    expect(req).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'medium' })
    // Two photos each for three check-ins: six images, NOW's first.
    const kinds = parts(req).map((p) => (p.type === 'text' ? p.text.split(':')[0] : p.type))
    expect(kinds.slice(1)).toEqual([
      'NOW',
      'image',
      'image',
      'EARLIER',
      'image',
      'image',
      'FIRST',
      'image',
      'image',
    ])
    const t = texts(req)
    expect(t).toContain('NOW: check-in of 2026-03-16, 2 photo(s)')
    expect(t).toContain('FIRST: check-in of 2026-02-01, 2 photo(s)')
    expect(t[0]).toContain('Trend: Synthetic trend line')
    expect(t[0]).toContain('weight -3.2 lb (-0.8 lb a week)')
    expect(t[0]).toContain('- week of 2026-03-16: average weight 180.4 lb from 5 weigh-in(s)')

    expect(read).toEqual({
      weekOf: '2026-03-16',
      summary: 'A synthetic summary.',
      regions: [
        { region: 'Shoulders/arms', trend: 'better', note: 'Note A' },
        { region: 'Chest', trend: 'same', note: 'Note B' },
        { region: 'Back width', trend: 'unclear', note: 'Note C' },
        { region: 'Midsection', trend: 'better', note: 'Note D' },
      ],
      withWeight: 'Synthetic weight fit',
      confidence: 'medium',
      next: ['One', 'Two', 'Three'],
      compared: ['2026-03-16', '2026-03-01', '2026-02-01'],
      judgedAt: NOW.toISOString(),
      model: 'claude-sonnet-5-5',
    })
    expect(usd).toBe(0)
  })

  it('gives no weight fit without a weight trend', async () => {
    const { ctx, asked } = await setup()
    const { read } = await readBodyChange(ctx, {
      weekOf: '2026-03-16',
      now: 3,
      earlier: [1],
      progress: progress(false),
    })
    expect(texts(asked[0])[0]).toContain('There is no weight trend.')
    expect(read.withWeight).toBeNull()
    expect(read.compared).toEqual(['2026-03-16', '2026-03-01'])
  })

  it('refuses with no AI call when a check-in has no photos to compare', async () => {
    const { ctx, asked } = await setup()
    const args = { weekOf: '2026-03-09', earlier: [1], progress: progress(true) }
    await expect(readBodyChange(ctx, { ...args, now: 2 })).rejects.toMatchObject({
      code: 'no_photos',
    })
    await expect(readBodyChange(ctx, { ...args, now: 3, earlier: [2] })).rejects.toMatchObject({
      code: 'no_earlier',
    })
    expect(asked).toHaveLength(0)
  })
})
