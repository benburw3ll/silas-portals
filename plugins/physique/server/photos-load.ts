// A check-in's photos as Claude is sent them (#942): the "Judge me" loader of server/index.ts
// (its `load` and photo loop in judgeOnce), shared so the weekly read of body change sends the
// same images. Each image is its view (at most AI_IMAGE_EDGE px, made by the widget) when there
// is one, else the original; a missing file or a blob that isn't an image is left out.
import { isImageBlobType, type PluginContext } from '@silas/sdk'
import { asc, eq } from 'drizzle-orm'
import { MAX_JUDGE_PHOTOS } from '../contract.ts'
import { PHOTOS, photosOf, type Entry } from './files.ts'
import type { JudgeImage } from './judge.ts'
import { checkins, files } from './schema.ts'

/** The image stored at a v0.1-style path ("photos/…", "inspiration/…"), or null. */
export async function loadImage(ctx: PluginContext, path: string): Promise<JudgeImage | null> {
  const row = (await ctx.db.select().from(files).where(eq(files.path, path)))[0]
  if (row === undefined) return null
  const blob = await ctx.blobs.get(row.view ?? row.original)
  return blob === null || !isImageBlobType(blob.type) ? null : { type: blob.type, data: blob.data }
}

/** A check-in's first `max` photos that load, in its order. */
export async function entryImages(
  ctx: PluginContext,
  entry: Entry,
  max: number = MAX_JUDGE_PHOTOS,
): Promise<JudgeImage[]> {
  const photos: JudgeImage[] = []
  for (const name of photosOf(entry)) {
    if (photos.length >= max) break
    const img = await loadImage(ctx, `${PHOTOS}/${name}`)
    if (img !== null) photos.push(img)
  }
  return photos
}

/** Every check-in, oldest first: its place in the list is its index. */
export async function loadCheckins(ctx: PluginContext): Promise<Entry[]> {
  return (await ctx.db.select().from(checkins).orderBy(asc(checkins.ord))).map(
    (r) => JSON.parse(r.data) as Entry,
  )
}
