// Front, back and side: the order photos are put in, which photo goes beside which, and the
// labelling of check-in photos as they come in, by the nightly job and by the owner's own pick.
// Synthetic data only: every photo is a flat colour made here, and the "AI" answers by colour.
import type { AiContent, AiRequest, PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import jpeg from 'jpeg-js'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { Dashboard, dashboard, setPhotoSide, type PhotoSideT } from '../contract.ts'
import { physiquePlugin } from '../server/index.ts'
import { photoContent } from '../server/judge.ts'
import { checkins, files } from '../server/schema.ts'
import { SIDE_MODEL } from '../server/side-detect.ts'
import { inPlace, partnerOf } from '../server/sides.ts'

function flat([r, g, b]: readonly [number, number, number]) {
  const data = new Uint8Array(40 * 60 * 4)
  for (let i = 0; i < data.length; i += 4) data.set([r, g, b, 255], i)
  return new Uint8Array(jpeg.encode({ width: 40, height: 60, data }, 90).data)
}
const RED = [200, 30, 30] as const
const GREEN = [30, 200, 30] as const
const BLUE = [30, 30, 200] as const
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const pixel = (img: { width: number; data: Uint8Array }, x: number, y: number) => [
  ...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 3),
]
const near = (got: number[], want: readonly number[]) =>
  got.every((v, i) => Math.abs(v - (want[i] ?? 0)) < 24)

const sides = (...list: (PhotoSideT | null)[]) => list.map((side) => ({ side }))

describe('the order and the pairs', () => {
  it('puts the front first, then the back, the side and the rest as they came', () => {
    const photos = [
      { name: 'a', side: null },
      { name: 'b', side: 'back' as const },
      { name: 'c', side: 'other' as const },
      { name: 'd', side: 'front' as const },
      { name: 'e', side: 'side' as const },
    ]
    expect(inPlace(photos).map((p) => p.name)).toEqual(['d', 'b', 'e', 'a', 'c'])
  })

  it('pairs a view with the same view, never a back with a front, and by place without labels', () => {
    // In place both are front, back: each goes beside its own view.
    expect(partnerOf(sides('front', 'back'), sides('front', 'back'), 1)).toEqual({
      index: 1,
      exact: true,
    })
    // The earlier check-in has only a back: the front has no partner, the back has.
    expect(partnerOf(sides('front', 'back'), sides('back'), 0)).toBeNull()
    expect(partnerOf(sides('front', 'back'), sides('back'), 1)).toEqual({ index: 0, exact: true })
    // A second front stands beside the earlier check-in's only front.
    expect(partnerOf(sides('front', 'front'), sides('front', 'back'), 1)).toEqual({
      index: 0,
      exact: false,
    })
    // No labels on the earlier one: by place, as before labels.
    expect(partnerOf(sides('front', 'back'), sides(null, null), 1)).toEqual({
      index: 1,
      exact: true,
    })
    expect(partnerOf(sides(null, null, null), sides(null), 2)).toEqual({ index: 0, exact: false })
    // Labels on the newer one only, its back sent first: each meets the photo that came where it
    // came, not the one in its new place.
    const placed = [
      { side: 'front' as const, at: 1 },
      { side: 'back' as const, at: 0 },
    ]
    expect(partnerOf(placed, sides(null, null), 0)).toEqual({ index: 1, exact: true })
    expect(partnerOf(placed, sides(null, null), 1)).toEqual({ index: 0, exact: true })
  })

  it('tells the judge which view a labelled photo is, and sends an unlabelled one as before', () => {
    const image = { type: 'image/jpeg' as const, data: flat(RED) }
    const content = photoContent([{ ...image, side: 'back' }, image])
    expect(content.map((c) => (c.type === 'text' ? c.text : c.type))).toEqual([
      'Photo 1: back view',
      'image',
      'image',
    ])
  })
})

const NOW = new Date('2026-03-05T14:00:00.000Z')

/** The check-in of four weeks ago, as it came in before labels: its back first, then its front. */
async function seed(db: PluginDb, blobs: Map<string, Uint8Array>) {
  const photos: [string, Uint8Array][] = [
    ['20260205-070000-1.jpg', flat(GREEN)],
    ['20260205-070000-2.jpg', flat(RED)],
  ]
  for (const [name, bytes] of photos) {
    blobs.set(sha(bytes), bytes)
    await db
      .insert(files)
      .values({ path: `photos/${name}`, original: sha(bytes), view: null, thumb: null })
  }
  const entry = { date: '2026-02-05', kind: 'checkin', weight: null, note: '' }
  await db.insert(checkins).values({
    ord: 0,
    data: JSON.stringify({ ...entry, photos: photos.map(([name]) => name) }),
  })
}

/** The fake judge of sides: red is a front, anything else a back, told from the bytes sent. */
const byColour = (request: AiRequest) => {
  const content = request.messages[0]?.content
  const parts: readonly AiContent[] =
    content === undefined || typeof content === 'string' ? [] : content
  const images = parts.flatMap((c) => (c.type === 'image' ? [c] : []))
  return {
    photos: images.map((image, i) => ({
      number: i + 1,
      view: image.data === Buffer.from(flat(RED)).toString('base64') ? 'front' : 'back',
    })),
  }
}

async function setup(json: ((r: AiRequest) => unknown) | null = byColour) {
  const plugin = physiquePlugin()
  const blobs = new Map<string, Uint8Array>()
  const db = testDb(plugin.migrations)
  const make = () => fakeContext({ now: NOW, db, blobs, ...(json === null ? {} : { json }) })
  await seed(db, blobs)
  const command = plugin.commands[0]
  if (command === undefined) throw new Error('no command')
  const send = async (colour: readonly [number, number, number], caption = 'weekly check in') => {
    const fake = make()
    const photo = { data: flat(colour), mediaType: 'image/jpeg' as const, caption }
    const arg = await command.photo?.claim(photo as never, fake.ctx)
    return { fake, reply: await command.photo?.run(arg ?? '', photo as never, fake.ctx) }
  }
  const action = async (name: string, input: unknown = {}) => {
    const found = plugin.actions.find((a) => a.contract.name === name)
    if (found === undefined) throw new Error(name)
    const fake = make()
    return { fake, out: await found.run(found.contract.input.parse(input), fake.ctx) }
  }
  const dash = async () => Dashboard.parse((await action(dashboard.name)).out)
  const stored = async () =>
    Object.fromEntries((await db.select().from(files)).map((r) => [r.path, r.side]))
  return { plugin, make, send, action, dash, stored }
}

describe('labelling check-in photos', () => {
  it('labels a new check-in photo and puts it beside the same view of four weeks before', async () => {
    const s = await setup()
    const { fake, reply } = await s.send(BLUE)
    // One small call labels the new photo and the earlier check-in's two, which had no label.
    expect(fake.asked).toHaveLength(1)
    expect(fake.asked[0]?.model).toBe(SIDE_MODEL)
    expect(reply?.text).toContain("Saved as this week's check-in. It is the **back** photo.")
    expect(reply?.text).toContain('Before and after (back): 2026-02-05 on the left')
    // The earlier check-in's back (green) is on the left, though its front is now its first photo.
    const img = jpeg.decode(reply?.photo?.data ?? new Uint8Array(), { useTArray: true })
    expect(near(pixel(img, 10, 10), GREEN)).toBe(true)
    expect(near(pixel(img, img.width - 10, 10), BLUE)).toBe(true)
    const d = await s.dash()
    expect(d.checkins[0]?.photos.map((p) => [p.name, p.side])).toEqual([
      ['20260205-070000-2.jpg', 'front'],
      ['20260205-070000-1.jpg', 'back'],
    ])
    // The front that follows goes beside the earlier front, and nothing is asked about twice.
    const front = await s.send(RED)
    expect(front.fake.asked).toHaveLength(1)
    expect(front.reply?.text).toContain('Before and after (front): 2026-02-05 on the left')
    const pair = jpeg.decode(front.reply?.photo?.data ?? new Uint8Array(), { useTArray: true })
    expect(near(pixel(pair, 10, 10), RED)).toBe(true)
    expect((await s.dash()).checkins[1]?.photos.map((p) => p.side)).toEqual(['front', 'back'])
    // Silas's tool pairs the same way, with no AI call of its own.
    const tool = await s.action('physique.beforeAfter')
    expect(tool.out).toMatchObject({ found: true, places: 2, views: ['front', 'back'] })
    expect(tool.fake.asked).toHaveLength(0)
  })

  it('saves the photo unlabelled when Claude can’t be asked, and a candid photo is never asked about', async () => {
    const s = await setup(null)
    const { reply } = await s.send(BLUE)
    expect(reply?.text).toMatch(/^Saved as this week's check-in\. Photo 1 of a new check-in/)
    // By place, as before labels: the earlier check-in's first photo.
    expect(reply?.text).toContain('Before and after: 2026-02-05 on the left')
    expect(Object.values(await s.stored())).toEqual([null, null, null])
    const labelled = await setup()
    const candid = await labelled.send(BLUE, 'candid at lunch')
    expect(candid.fake.asked).toHaveLength(0)
  })

  it('catches up at night, once, and keeps the owner’s own label', async () => {
    const s = await setup()
    const job = s.plugin.jobs.find((j) => j.name === 'physique.sides')
    if (job === undefined) throw new Error('no job')
    const first = s.make()
    await job.run(first.job)
    expect(first.asked).toHaveLength(1)
    expect(await s.stored()).toEqual({
      'photos/20260205-070000-1.jpg': 'back',
      'photos/20260205-070000-2.jpg': 'front',
    })
    const again = s.make()
    await job.run(again.job)
    expect(again.asked).toHaveLength(0)
    // The owner's pick replaces a label, and the photos are shown in its order.
    const set = await s.action(setPhotoSide.name, { name: '20260205-070000-1.jpg', side: 'side' })
    expect(set.out).toEqual({ saved: true })
    expect((await s.dash()).checkins[0]?.photos.map((p) => p.side)).toEqual(['front', 'side'])
  })
})
