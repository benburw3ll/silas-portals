// A check-in's photos as Claude is sent them (#942): the "Judge me" loader of server/index.ts
// (its `load` and photo loop in judgeOnce), shared so the weekly read of body change sends the
// same images. Each image is its view (at most AI_IMAGE_EDGE px, made by the widget) when there
// is one, else the original; a missing file or a blob that isn't an image is left out. The photos
// are in place (server/sides.ts): front, back, side, then the rest.
import { isImageBlobType, type PluginContext } from '@silas/sdk'
import { asc, eq, inArray } from 'drizzle-orm'
import { MAX_JUDGE_PHOTOS, type PhotoSideT } from '../contract.ts'
import { PHOTOS, photosOf, type Entry } from './files.ts'
import type { JudgeImage } from './judge.ts'
import { checkins, files } from './schema.ts'
import { inPlace, sideOf } from './sides.ts'

/** The image stored at a v0.1-style path ("photos/…", "inspiration/…"), or null. */
export async function loadImage(ctx: PluginContext, path: string): Promise<JudgeImage | null> {
  const row = (await ctx.db.select().from(files).where(eq(files.path, path)))[0]
  if (row === undefined) return null
  const blob = await ctx.blobs.get(row.view ?? row.original)
  return blob === null || !isImageBlobType(blob.type) ? null : { type: blob.type, data: blob.data }
}

/** A check-in's photo with its side and its files row (undefined when the photo isn't stored). */
export interface PlacedPhoto {
  name: string
  side: PhotoSideT | null
  row: typeof files.$inferSelect | undefined
  /** Where it came in its check-in, from 0: the order before any label placed it. */
  at: number
}

/** A check-in's photos in place: front, back, side, then the rest as they came. */
export async function placedPhotos(ctx: PluginContext, entry: Entry): Promise<PlacedPhoto[]> {
  const names = photosOf(entry)
  if (names.length === 0) return []
  const rows = await ctx.db
    .select()
    .from(files)
    .where(
      inArray(
        files.path,
        names.map((n) => `${PHOTOS}/${n}`),
      ),
    )
  const byPath = new Map(rows.map((r) => [r.path, r]))
  return inPlace(
    names.map((name, at) => {
      const row = byPath.get(`${PHOTOS}/${name}`)
      return { name, side: sideOf(row?.side), row, at }
    }),
  )
}

/** A check-in's first `max` photos that load, in place, each with its side. */
export async function entryImages(
  ctx: PluginContext,
  entry: Entry,
  max: number = MAX_JUDGE_PHOTOS,
): Promise<JudgeImage[]> {
  const photos: JudgeImage[] = []
  for (const p of await placedPhotos(ctx, entry)) {
    if (photos.length >= max) break
    if (p.row === undefined) continue
    const blob = await ctx.blobs.get(p.row.view ?? p.row.original)
    if (blob !== null && isImageBlobType(blob.type)) {
      photos.push({ type: blob.type, data: blob.data, side: p.side })
    }
  }
  return photos
}

/** Every check-in, oldest first: its place in the list is its index. */
export async function loadCheckins(ctx: PluginContext): Promise<Entry[]> {
  return (await ctx.db.select().from(checkins).orderBy(asc(checkins.ord))).map(
    (r) => JSON.parse(r.data) as Entry,
  )
}
