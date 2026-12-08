// The before-and-after picture: the stitch itself, which check-in is the "before", Silas's tool
// and the reply to a new check-in photo. Synthetic data only: every photo is a flat colour made
// here with jpeg-js.
import type { PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import jpeg from 'jpeg-js'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { beforeAfter } from '../contract.ts'
import { apartWords } from '../format.ts'
import { beforeOf, newestWithPhotos } from '../server/before-after.ts'
import { physiquePlugin } from '../server/index.ts'
import { checkins, files } from '../server/schema.ts'
import { exifOrientation, sideBySide, STITCH_GAP, upright } from '../server/stitch.ts'

/** A JPEG of one colour. */
function flat(width: number, height: number, [r, g, b]: readonly [number, number, number]) {
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < data.length; i += 4) data.set([r, g, b, 255], i)
  return new Uint8Array(jpeg.encode({ width, height, data }, 90).data)
}
const RED = [200, 30, 30] as const
const BLUE = [30, 30, 200] as const
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const pixel = (img: { width: number; data: Uint8Array }, x: number, y: number) => [
  ...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 3),
]
const near = (got: number[], want: readonly number[]) =>
  got.every((v, i) => Math.abs(v - (want[i] ?? 0)) < 24)

/** An APP1 EXIF block saying `orientation`, put after the JPEG's first two bytes. */
function withOrientation(bytes: Uint8Array, orientation: number): Uint8Array {
  const exif = [
    0xff,
    0xe1,
    0x00,
    0x22,
    0x45,
    0x78,
    0x69,
    0x66,
    0x00,
    0x00, // APP1, its length, "Exif\0\0"
    0x4d,
    0x4d,
    0x00,
    0x2a,
    0x00,
    0x00,
    0x00,
    0x08, // big-endian TIFF, IFD at 8
    0x00,
    0x01, // one entry
    0x01,
    0x12,
    0x00,
    0x03,
    0x00,
    0x00,
    0x00,
    0x01,
    0x00,
    orientation,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00, // no next IFD
  ]
  return new Uint8Array([...bytes.subarray(0, 2), ...exif, ...bytes.subarray(2)])
}

describe('the stitch', () => {
  it('puts the before on the left and the after on the right, at one height', () => {
    const made = sideBySide(flat(40, 60, RED), flat(80, 120, BLUE), {
      before: '2026-02-05',
      after: '2026-03-05',
    })
    expect(made).not.toBeNull()
    const img = jpeg.decode(made ?? new Uint8Array(), { useTArray: true })
    // Both scaled to the taller photo's height: 80 wide each, with the gap between.
    expect([img.width, img.height]).toEqual([80 + STITCH_GAP + 80, 120])
    expect(near(pixel(img, 40, 20), RED)).toBe(true)
    expect(near(pixel(img, 80 + STITCH_GAP + 40, 20), BLUE)).toBe(true)
    // Each day is written in its photo's bottom-left corner: white dots on a dark plate.
    const corner = (x0: number) =>
      Array.from({ length: 60 }, (_, i) => pixel(img, x0 + 1 + (i % 30), 119 - Math.floor(i / 6)))
    for (const x0 of [0, 80 + STITCH_GAP]) {
      expect(corner(x0).some((p) => p.every((v) => v < 110))).toBe(true)
    }
  })

  it('turns a sideways phone photo upright by its EXIF orientation', () => {
    const sideways = withOrientation(flat(120, 60, RED), 6)
    expect(exifOrientation(sideways)).toBe(6)
    expect(exifOrientation(flat(8, 8, RED))).toBe(1)
    const made = sideBySide(sideways, flat(60, 120, BLUE))
    const img = jpeg.decode(made ?? new Uint8Array(), { useTArray: true })
    expect([img.width, img.height]).toEqual([60 + STITCH_GAP + 60, 120])
    // Orientation 6 is a quarter turn clockwise: the stored top-left ends up top-right.
    const turned = upright(
      { width: 2, height: 1, data: new Uint8Array([1, 1, 1, 255, 9, 9, 9, 255]) },
      6,
    )
    expect([turned.width, turned.height, turned.data[0], turned.data[4]]).toEqual([1, 2, 1, 9])
  })

  it('answers null for anything but two JPEGs', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
    expect(sideBySide(png, flat(8, 8, RED))).toBeNull()
    expect(sideBySide(flat(8, 8, RED), new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]))).toBeNull()
  })
})

describe('which check-in is the before', () => {
  const entry = (date: string, photos = 1, kind = 'checkin') => ({
    date,
    kind,
    photos: Array.from({ length: photos }, (_, i) => `${date}-${String(i)}.jpg`),
  })

  it('takes the check-in nearest four weeks back, never a nearer one, a candid or one without photos', () => {
    const weekly = [
      entry('2026-01-29'),
      entry('2026-02-05'),
      entry('2026-02-05', 1, 'candid'),
      entry('2026-02-12'),
      entry('2026-02-19', 0),
      entry('2026-02-26'),
      entry('2026-03-05'),
    ]
    expect(newestWithPhotos(weekly)).toBe(6)
    expect(beforeOf(weekly, 6)).toBe(1)
    // The week four back was missed: its neighbours are as near, and the older one is taken.
    const missed = [entry('2026-01-29'), entry('2026-02-12'), entry('2026-03-05')]
    expect(beforeOf(missed, 2)).toBe(0)
    // A long gap falls back to the newest one older than that; two weeks back is too near.
    expect(beforeOf([entry('2025-12-04'), entry('2026-01-01'), entry('2026-03-05')], 2)).toBe(1)
    expect(beforeOf([entry('2026-02-19'), entry('2026-03-05')], 1)).toBeNull()
    expect(beforeOf(weekly, 6, 1)).toBe(5)
    expect([apartWords(28), apartWords(7), apartWords(30)]).toEqual([
      '4 weeks',
      '1 week',
      '30 days',
    ])
  })
})

const NOW = new Date('2026-03-05T14:00:00.000Z')

/** Two made-up check-ins four weeks apart, and one from last week, each with one flat photo. */
async function seed(db: PluginDb, blobs: Map<string, Uint8Array>) {
  const photos: [string, string, Uint8Array][] = [
    ['2026-02-05', '20260205-070000-1.jpg', flat(40, 60, RED)],
    ['2026-02-26', '20260226-070000-1.jpg', flat(40, 60, [30, 200, 30])],
  ]
  for (const [i, [date, name, bytes]] of photos.entries()) {
    blobs.set(sha(bytes), bytes)
    await db
      .insert(files)
      .values({ path: `photos/${name}`, original: sha(bytes), view: null, thumb: null })
    const data = JSON.stringify({ date, kind: 'checkin', weight: null, note: '', photos: [name] })
    await db.insert(checkins).values({ ord: i, data })
  }
}

async function setup() {
  const plugin = physiquePlugin()
  const blobs = new Map<string, Uint8Array>()
  const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations), blobs })
  await seed(fake.ctx.db, blobs)
  const action = plugin.actions.find((a) => a.contract.name === beforeAfter.name)
  const command = plugin.commands[0]
  if (action === undefined || command === undefined) throw new Error('no action or command')
  return { fake, action, command }
}

describe('physique.beforeAfter and the door', () => {
  it('hands Silas the newest check-in beside the one four weeks back, and says when there is none', async () => {
    const { fake, action } = await setup()
    // Last week's check-in has only one three weeks before it: that one, as the nearest far enough back.
    const out = beforeAfter.output.parse(await action.run({}, fake.ctx))
    expect(out).toMatchObject({
      found: true,
      before: { index: 0, date: '2026-02-05' },
      after: { index: 1, date: '2026-02-26' },
      days: 21,
      places: 1,
    })
    expect(out.chatPhotos).toHaveLength(1)
    expect(out.chatPhotos?.[0]?.caption).toBe('2026-02-05 and 2026-02-26, 3 weeks apart')
    const img = jpeg.decode(Buffer.from(out.chatPhotos?.[0]?.data ?? '', 'base64'), {
      useTArray: true,
    })
    expect(near(pixel(img, 10, 10), RED)).toBe(true)
    // The first check-in has nothing before it.
    const first = beforeAfter.output.parse(await action.run({ date: '2026-02-05' }, fake.ctx))
    expect(first).toMatchObject({ found: false, reason: 'no-earlier', chatPhotos: null })
    // A day with no check-in falls to the newest one before it, and says which.
    const between = beforeAfter.output.parse(await action.run({ date: '2026-03-01' }, fake.ctx))
    expect(between).toMatchObject({ found: true, after: { index: 1, date: '2026-02-26' } })
    // No AI is asked at any point.
    expect(fake.asked).toHaveLength(0)
  })

  it('answers a new check-in photo with it beside the one from four weeks before', async () => {
    const { fake, command } = await setup()
    const photo = {
      data: flat(40, 60, BLUE),
      mediaType: 'image/jpeg' as const,
      caption: 'weekly check in',
    }
    const arg = await command.photo?.claim(photo as never, fake.ctx)
    const reply = await command.photo?.run(arg ?? '', photo as never, fake.ctx)
    expect(reply?.text).toContain("Saved as this week's check-in.")
    expect(reply?.text).toContain(
      'Before and after: 2026-02-05 on the left, today on the right (4 weeks apart).',
    )
    expect(reply?.photo?.mediaType).toBe('image/jpeg')
    const img = jpeg.decode(reply?.photo?.data ?? new Uint8Array(), { useTArray: true })
    expect(near(pixel(img, 10, 10), RED)).toBe(true)
    expect(near(pixel(img, img.width - 10, 10), BLUE)).toBe(true)
    // A candid photo is saved without one; `/physique before` sends the check-in's on request.
    const candid = { ...photo, data: flat(40, 60, RED), caption: 'candid at lunch' }
    const plain = await command.photo?.run('at lunch', candid as never, fake.ctx)
    expect(plain?.photo).toBeUndefined()
    const asked = await command.run('before and after', fake.ctx)
    expect(asked.photo?.mediaType).toBe('image/jpeg')
    expect(asked.text).toContain('**2026-02-05** on the left, **2026-03-05** on the right')
  })
})
