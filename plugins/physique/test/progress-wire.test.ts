// The weekly read wired end to end (#942): physique.readProgress runs the real readBodyChange
// against the fake AI client, saves the read and sends physique.progressRead, and
// physique.progress returns it; "Judge me" hears the previous scores and the newest read.
// Synthetic data only: made-up check-ins and "photos" of random bytes behind a JPEG header.
import type { ActionImpl, AiRequest, PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { createHash, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { Progress } from '../contract.ts'
import { physiquePlugin } from '../server/index.ts'
import { checkins, files } from '../server/schema.ts'

/** A Monday. */
const NOW = new Date('2026-02-09T12:00:00.000Z')
const jpeg = () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...randomBytes(48)])
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

const ENTRIES = [
  { date: '2026-01-05', weight: 200, photos: ['w1-1.jpg'], scores: { Overall: 6, Chest: 5 } },
  { date: '2026-02-03', weight: 196, photos: ['w5-1.jpg', 'w5-2.jpg'], scores: null },
]

async function seed(db: PluginDb, blobs: Map<string, Uint8Array>, stored = true) {
  for (const name of stored ? ENTRIES.flatMap((e) => e.photos) : []) {
    const bytes = jpeg()
    blobs.set(sha(bytes), bytes)
    await db
      .insert(files)
      .values({ path: `photos/${name}`, original: sha(bytes), view: null, thumb: null })
  }
  await db.insert(checkins).values(ENTRIES.map((e, ord) => ({ ord, data: JSON.stringify(e) })))
}

const region = { trend: 'better', note: 'Synthetic note.' }
const BODY_READ = {
  summary: 'Synthetic read summary.',
  regions: { shoulders_arms: region, chest: region, back_width: region, midsection: region },
  with_weight: 'Synthetic fat loss.',
  confidence: 'medium',
  next: ['Synthetic focus'],
}
const JUDGED = {
  scores: { shoulders_arms: 7, chest: 6, back_width: 5, midsection: 4, grooming: 6, overall: 7 },
  physique_notes: ['Note.'],
  grooming: [],
  fashion: [],
  priorities: ['P1'],
  vs_inspiration: [],
}

function setup(json: (r: AiRequest) => unknown) {
  const plugin = physiquePlugin()
  const db = testDb(plugin.migrations)
  const blobs = new Map<string, Uint8Array>()
  const call = async (name: string, input: unknown = {}) => {
    const a: ActionImpl | undefined = plugin.actions.find((x) => x.contract.name === name)
    if (a === undefined) throw new Error(name)
    const c = fakeContext({
      now: NOW,
      db,
      blobs,
      json,
      owner: { timeZone: 'UTC', units: { weight: 'lb', length: 'cm', temperature: 'c' } },
    })
    const out: unknown = await a.run(a.contract.input.parse(input), c.ctx)
    return { out: a.contract.output.parse(out) as Record<string, unknown>, c }
  }
  return { db, blobs, call }
}

const images = (r: AiRequest | undefined) =>
  (r?.messages[0]?.content as { type: string }[] | undefined)?.filter((p) => p.type === 'image')
    .length

describe('the weekly read, wired', () => {
  it('reads with the real readBodyChange, saves the read and physique.progress returns it', async () => {
    const s = setup(() => BODY_READ)
    await seed(s.db, s.blobs)
    const { out, c } = await s.call('physique.readProgress')
    expect(out).toMatchObject({
      reason: null,
      read: {
        weekOf: '2026-02-02',
        summary: 'Synthetic read summary.',
        compared: ['2026-02-03', '2026-01-05'],
      },
    })
    expect(c.asked).toHaveLength(1)
    expect(images(c.asked[0])).toBe(3)
    expect(c.emitted.map((e) => e.topic)).toContain('physique.progressRead')

    const p = Progress.parse((await s.call('physique.progress')).out)
    expect(p.read).toMatchObject({ weekOf: '2026-02-02', summary: 'Synthetic read summary.' })
  })

  it('answers no-photos when the photos named are not stored, with no AI call', async () => {
    const s = setup(() => BODY_READ)
    await seed(s.db, s.blobs, false)
    const { out, c } = await s.call('physique.readProgress')
    expect(out).toEqual({ read: null, reason: 'no-photos', usd: 0 })
    expect(c.asked).toHaveLength(0)
  })
})

describe('Judge me, wired', () => {
  it('tells the judge the previous scores and the newest read', async () => {
    const s = setup((r) => (images(r) === 3 ? BODY_READ : JUDGED))
    await seed(s.db, s.blobs)
    await s.call('physique.readProgress')
    const { c } = await s.call('physique.judge', { index: 1 })
    const sent = JSON.stringify(c.asked[0]?.messages)
    expect(sent).toContain('My last judged check-in, of 2026-01-05, scored: Chest 5, Overall 6.')
    expect(sent).toContain('(week of 2026-02-02) said: Synthetic read summary.')
  })
})
