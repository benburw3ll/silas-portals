// The before-and-after picture: a check-in's photos, each beside the photo of the same view (front
// beside front, back beside back; the same place where a label is missing) of the check-in from
// about four weeks earlier, stitched by server/stitch.ts. No AI and nothing
// stored: the picture is made from the kept photos when it is asked for. The widget, Silas's tool,
// `/physique before` and the reply to a new check-in photo all come through here, so they show
// the same picture.
import { isImageBlobType, MAX_CHAT_PHOTOS, type PluginContext } from '@silas/sdk'
import { BEFORE_AFTER_WEEKS, type BeforeAfterReason } from '../contract.ts'
import { kindOf, photosOf, type Entry } from './files.ts'
import { placedPhotos, type PlacedPhoto } from './photos-load.ts'
import { partnerOf, viewOf, type View } from './sides.ts'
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
const imageOf = (photo: PlacedPhoto): string | null =>
  photo.row === undefined ? null : (photo.row.view ?? photo.row.original)

async function pictureOf(
  ctx: PluginContext,
  before: { photo: PlacedPhoto; date: string },
  after: { photo: PlacedPhoto; date: string },
): Promise<Uint8Array | null> {
  const left = imageOf(before.photo)
  const right = imageOf(after.photo)
  if (left === null || right === null) return null
  const key = `${left}:${right}:${before.date}:${after.date}`
  const kept = cache.get(key)
  if (kept !== undefined) return kept
  const load = async (id: string) => {
    const blob = await ctx.blobs.get(id)
    return blob === null || !isImageBlobType(blob.type) ? null : blob.data
  }
  const leftBytes = await load(left)
  const rightBytes = await load(right)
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
      /** How many of the after's photos have a real partner in the before, five at most. */
      places: number
      pictures: Uint8Array[]
      /** Each picture's view, in the pictures' order; null for a photo with no label. */
      views: (View | null)[]
    }
  | { found: false; reason: BeforeAfterReason; before: Side | null; after: Side | null }

/**
 * The before-and-after pictures of entry `after` (the newest check-in with photos when not given),
 * as JPEGs. Each photo goes beside the earlier check-in's photo of the same view (front beside
 * front, back beside back), or, where a label is missing, the one in the same place
 * (partnerOf, server/sides.ts). Without `photo` or `name`: every photo with a real partner, up to
 * five. With `photo` (from 0): that one of them, and past them the photos whose partner is a
 * stand-in (the earlier check-in's first of that view, or its first). With `name`: that photo of
 * the after, by its file name.
 */
export async function beforeAfterOf(
  ctx: PluginContext,
  entries: readonly Entry[],
  opts: {
    after?: number | undefined
    weeks?: number | undefined
    photo?: number | undefined
    name?: string | undefined
  } = {},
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
  const afterPhotos = await placedPhotos(ctx, afterEntry)
  const beforePhotos = await placedPhotos(ctx, beforeEntry)
  interface Pair {
    after: PlacedPhoto
    before: PlacedPhoto
    exact: boolean
  }
  const pairs = afterPhotos.flatMap((photo, p): Pair[] => {
    const partner = partnerOf(afterPhotos, beforePhotos, p)
    const beside = partner === null ? undefined : beforePhotos[partner.index]
    return partner === null || beside === undefined
      ? []
      : [{ after: photo, before: beside, exact: partner.exact }]
  })
  const exact = pairs.filter((pair) => pair.exact)
  const places = Math.min(MAX_CHAT_PHOTOS, exact.length)
  // The real partners first, then the stand-ins, each in the photos' order.
  const ordered = [...exact, ...pairs.filter((pair) => !pair.exact)]
  const wanted =
    opts.name !== undefined
      ? pairs.filter((pair) => pair.after.name === opts.name)
      : opts.photo !== undefined
        ? ordered.slice(opts.photo, opts.photo + 1)
        : exact.slice(0, places)
  const pictures: Uint8Array[] = []
  const views: (View | null)[] = []
  for (const pair of wanted) {
    // Between pictures, core's other work gets its turn: stitching is all on one thread.
    if (pictures.length > 0) await new Promise((resolve) => setImmediate(resolve))
    const picture = await pictureOf(
      ctx,
      { photo: pair.before, date: before.date },
      { photo: pair.after, date: after.date },
    )
    if (picture === null) continue
    pictures.push(picture)
    views.push(viewOf(pair.after.side))
  }
  if (pictures.length === 0) return { found: false, reason: 'unreadable', before, after }
  const days = daysApart(before.date, after.date)
  return { found: true, before, after, days, places, pictures, views }
}

/**
 * The photo names of entry `after` and of its "before", for labelling both sides of a before and
 * after before it is made (server/side-detect.ts); [] when there is no such entry.
 */
export function pairPhotoNames(
  entries: readonly Entry[],
  after: number | null,
  weeks?: number,
): string[] {
  const afterEntry = after === null ? undefined : entries[after]
  if (after === null || afterEntry === undefined) return []
  const before = beforeOf(entries, after, weeks)
  const beforeEntry = before === null ? undefined : entries[before]
  return [...photosOf(afterEntry), ...(beforeEntry === undefined ? [] : photosOf(beforeEntry))]
}

/** Why there is no picture, in the owner's words. */
export const NO_BEFORE_AFTER: Readonly<Record<BeforeAfterReason, string>> = {
  'no-photos': 'No check-in with photos yet: send a progress photo first.',
  'no-earlier':
    'No earlier check-in with photos to put beside it yet: a before and after needs one from about 4 weeks before.',
  unreadable:
    'Those photos can’t be put side by side: a before and after needs JPEG photos on both sides.',
}
