// The before-and-after picture: a check-in's photos, each beside the photo in the same place of
// the check-in from about four weeks earlier, stitched by server/stitch.ts. No AI and nothing
// stored: the picture is made from the kept photos when it is asked for. The widget, Silas's tool,
// `/physique before` and the reply to a new check-in photo all come through here, so they show
// the same picture.
import { isImageBlobType, MAX_CHAT_PHOTOS, type PluginContext } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { BEFORE_AFTER_WEEKS, type BeforeAfterReason } from '../contract.ts'
import { kindOf, PHOTOS, photosOf, type Entry } from './files.ts'
import { files } from './schema.ts'
import { sideBySide } from './stitch.ts'

const DAY_MS = 86_400_000
/** A "before" may be this many days nearer than the weeks asked for: a check-in a day early counts. */
const SLACK_DAYS = 7

const dayOf = (e: Entry): string => String(e.date).slice(0, 10)
const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`)

/** Whole days from one day to a later one. */
export const daysApart = (from: string, to: string): number =>
  Math.round((dayNumber(to) - dayNumber(from)) / DAY_MS)

const isCheckinWithPhotos = (e: Entry) => kindOf(e) === 'checkin' && photosOf(e).length > 0

/** The newest check-in with photos (never a candid photo), by day and then by its place; or null. */
export function newestWithPhotos(entries: readonly Entry[]): number | null {
  let best: number | null = null
  for (const [i, e] of entries.entries()) {
    if (!isCheckinWithPhotos(e)) continue
    const than = best === null ? undefined : entries[best]
    if (than === undefined || dayOf(e) >= dayOf(than)) best = i
  }
  return best
}

/**
 * The "before" of entry `after`: the check-in with photos whose day is nearest `weeks` weeks
 * earlier, among those at least that long less a week before it. So a weekly check-in finds the
 * one exactly four weeks back, a missed week falls to its neighbour, and a gap falls back to the
 * newest one older than that; of two equally near, the older. Null with none that far back.
 */
export function beforeOf(
  entries: readonly Entry[],
  after: number,
  weeks: number = BEFORE_AFTER_WEEKS,
): number | null {
  const target = entries[after]
  if (target === undefined) return null
  const want = weeks * 7
  const least = Math.max(1, want - SLACK_DAYS)
  let best: { index: number; days: number } | null = null
  for (const [i, e] of entries.entries()) {
    if (i === after || !isCheckinWithPhotos(e)) continue
    const days = daysApart(dayOf(e), dayOf(target))
    if (!(days >= least)) continue
    const off = Math.abs(days - want)
    const bestOff = best === null ? Infinity : Math.abs(best.days - want)
    // Nearest first; then the older; then, on one day, the later entry.
    if (off < bestOff || (off === bestOff && best !== null && days >= best.days)) {
      best = { index: i, days }
    }
  }
  return best === null ? null : best.index
}

/**
 * The last pictures made, by the two images and their days: the widget asks again on every change
 * in the portal, and stitching holds core's one thread for a moment. Bytes only, a dozen at most.
 */
const CACHE_SIZE = 12
const cache = new Map<string, Uint8Array>()

/** The image a photo's file row shows: its 1024 px copy when there is one, else the original. */
async function imageOf(
  ctx: PluginContext,
  name: string,
): Promise<{ id: string; load: () => Promise<Uint8Array | null> } | null> {
  const row = (
    await ctx.db
      .select()
      .from(files)
      .where(eq(files.path, `${PHOTOS}/${name}`))
  )[0]
  if (row === undefined) return null
  const id = row.view ?? row.original
  return {
    id,
    load: async () => {
      const blob = await ctx.blobs.get(id)
      return blob === null || !isImageBlobType(blob.type) ? null : blob.data
    },
  }
}

async function pictureOf(
  ctx: PluginContext,
  before: { name: string; date: string },
  after: { name: string; date: string },
): Promise<Uint8Array | null> {
  const left = await imageOf(ctx, before.name)
  const right = await imageOf(ctx, after.name)
  if (left === null || right === null) return null
  const key = `${left.id}:${right.id}:${before.date}:${after.date}`
  const kept = cache.get(key)
  if (kept !== undefined) return kept
  const leftBytes = await left.load()
  const rightBytes = await right.load()
  if (leftBytes === null || rightBytes === null) return null
  const picture = sideBySide(leftBytes, rightBytes, { before: before.date, after: after.date })
  if (picture === null) return null
  cache.set(key, picture)
  const oldest = cache.keys().next()
  if (cache.size > CACHE_SIZE && oldest.done !== true) cache.delete(oldest.value)
  return picture
}

interface Side {
  index: number
  date: string
}

export type BeforeAfter =
  | {
      found: true
      before: Side
      after: Side
      days: number
      /** How many photos the two check-ins have in the same place, five at most. */
      places: number
      pictures: Uint8Array[]
    }
  | { found: false; reason: BeforeAfterReason; before: Side | null; after: Side | null }

/**
 * The before-and-after pictures of entry `after` (the newest check-in with photos when not given),
 * as JPEGs. With `photo`, only that photo of it (from 0), beside the earlier check-in's photo in
 * the same place, or its first when it has fewer; without, every place both have, up to five.
 */
export async function beforeAfterOf(
  ctx: PluginContext,
  entries: readonly Entry[],
  opts: { after?: number | undefined; weeks?: number | undefined; photo?: number | undefined } = {},
): Promise<BeforeAfter> {
  const afterIndex = opts.after ?? newestWithPhotos(entries)
  const afterEntry = afterIndex === null ? undefined : entries[afterIndex]
  if (afterIndex === null || afterEntry === undefined || photosOf(afterEntry).length === 0) {
    return { found: false, reason: 'no-photos', before: null, after: null }
  }
  const after: Side = { index: afterIndex, date: dayOf(afterEntry) }
  const beforeIndex = beforeOf(entries, afterIndex, opts.weeks)
  const beforeEntry = beforeIndex === null ? undefined : entries[beforeIndex]
  if (beforeIndex === null || beforeEntry === undefined) {
    return { found: false, reason: 'no-earlier', before: null, after }
  }
  const before: Side = { index: beforeIndex, date: dayOf(beforeEntry) }
  const afterPhotos = photosOf(afterEntry)
  const beforePhotos = photosOf(beforeEntry)
  const places = Math.min(MAX_CHAT_PHOTOS, afterPhotos.length, beforePhotos.length)
  const wanted =
    opts.photo === undefined ? Array.from({ length: places }, (_, i) => i) : [opts.photo]
  const pictures: Uint8Array[] = []
  for (const place of wanted) {
    const afterName = afterPhotos[place]
    const beforeName = beforePhotos[place] ?? beforePhotos[0]
    if (afterName === undefined || beforeName === undefined) continue
    // Between pictures, core's other work gets its turn: stitching is all on one thread.
    if (pictures.length > 0) await new Promise((resolve) => setImmediate(resolve))
    const picture = await pictureOf(
      ctx,
      { name: beforeName, date: before.date },
      { name: afterName, date: after.date },
    )
    if (picture !== null) pictures.push(picture)
  }
  if (pictures.length === 0) return { found: false, reason: 'unreadable', before, after }
  return { found: true, before, after, days: daysApart(before.date, after.date), places, pictures }
}

/** Why there is no picture, in the owner's words. */
export const NO_BEFORE_AFTER: Readonly<Record<BeforeAfterReason, string>> = {
  'no-photos': 'No check-in with photos yet: send a progress photo first.',
  'no-earlier':
    'No earlier check-in with photos to put beside it yet: a before and after needs one from about 4 weeks before.',
  unreadable:
    'Those photos can’t be put side by side: a before and after needs JPEG photos on both sides.',
}
