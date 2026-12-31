// A room's photos (ADR-0057): each kept as a blob of To-do's with a row in todo_room_photos, its
// room (or none) and the owner day, until the owner deletes it. The same bytes are one row. The
// room comes from the owner's words (roomFromWords) or the widget's pick, never from the picture.
// lookAtPhoto hands one back for Silas to look at again (ADR-0098); pickPhoto and madeFrom serve
// that and "Ready for next 5?" (photo.ts, ADR-0099). Nothing here calls Claude. Logs hold ids,
// counts and sizes: never a caption, a room's name or the bytes.
import {
  ActionError,
  IMAGE_BLOB_TYPES,
  MAX_LOOK_PHOTO_BYTES,
  MAX_LOOK_PHOTO_SIDE,
  type AiImageType,
  type PluginContext,
  uuidv7,
} from '@silas/sdk'
import {
  and,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  max,
  sql,
  type SQL,
} from 'drizzle-orm'
import { MAX_LOOK_TITLES, type RoomPhoto } from '../contract.ts'
import { imageSize } from './image-size.ts'
import { roomPhotos, suggestions, tasks } from './schema.ts'
import { allRooms, changed, openTasks, roomIdIn, type RoomRow } from './store.ts'
import { storedTasks } from './suggestions.ts'

export type RoomPhotoRow = typeof roomPhotos.$inferSelect

interface KeepPhoto {
  data: Uint8Array
  /** When the door knows them (Telegram); otherwise read from the photo's header. */
  width?: number | undefined
  height?: number | undefined
  /** The room the owner named, or null for none. */
  roomId: string | null
  source: 'widget' | 'telegram'
}

const photoGone = () => new ActionError('not_found', 'That photo is gone.', 404)

/** The words of a caption, lowercased, apart: "the Study-nook!" is "the study nook". */
export const captionWords = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== '')

/**
 * The room a caption names, by whole words in any case, the longest name first ("Study Nook"
 * before "Study"); null when it names none. A name is never made from the words.
 */
export function roomFromWords(
  text: string,
  rooms: readonly Pick<RoomRow, 'id' | 'name'>[],
): string | null {
  const said = ` ${captionWords(text).join(' ')} `
  const named = rooms
    .map((r) => ({ id: r.id, key: captionWords(r.name).join(' ') }))
    .filter((r) => r.key !== '')
    .sort((a, b) => b.key.length - a.key.length)
    .find((r) => said.includes(` ${r.key} `))
  return named?.id ?? null
}

/**
 * Keeps a photo: its bytes as a blob and a row with its room and day. The same bytes again keep
 * the row there is, moved to the room named when one is. Refuses what isn't an image (400).
 */
export async function keepPhoto(
  ctx: PluginContext,
  input: KeepPhoto,
): Promise<{ row: RoomPhotoRow; again: boolean }> {
  const blob = await ctx.blobs.put(input.data, { types: IMAGE_BLOB_TYPES })
  const at = ctx.now().toISOString()
  const [known] = await ctx.db.select().from(roomPhotos).where(eq(roomPhotos.blobId, blob.id))
  if (known !== undefined) {
    const row =
      input.roomId === null || input.roomId === known.roomId
        ? known
        : await setPhotoRoom(ctx, known.id, input.roomId)
    ctx.log.info({ photo: row.id, room: row.roomId, bytes: blob.bytes }, 'room photo kept again')
    return { row, again: true }
  }
  const read =
    input.width === undefined || input.height === undefined ? imageSize(input.data) : null
  // A header that can't be read keeps 1 × 1: the size is only for the body's layout.
  const width = input.width ?? read?.width ?? 1
  const height = input.height ?? read?.height ?? 1
  const [added] = await ctx.db
    .insert(roomPhotos)
    .values({
      id: uuidv7(),
      blobId: blob.id,
      roomId: input.roomId,
      day: ctx.dayOf(),
      mediaType: blob.type,
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(height)),
      bytes: blob.bytes,
      source: input.source,
      createdAt: at,
      updatedAt: at,
    })
    .onConflictDoNothing({ target: roomPhotos.blobId })
    .returning()
  // The same bytes arrived twice at once and the other's row won: that row is the kept one.
  const row =
    added ??
    (await ctx.db.select().from(roomPhotos).where(eq(roomPhotos.blobId, blob.id)))[0] ??
    null
  if (row === null) throw new Error('the kept photo has no row')
  ctx.log.info(
    { photo: row.id, room: row.roomId, bytes: blob.bytes, source: input.source },
    'room photo kept',
  )
  changed(ctx)
  return { row, again: added === undefined }
}

async function photoById(ctx: PluginContext, id: string): Promise<RoomPhotoRow | undefined> {
  const [row] = await ctx.db.select().from(roomPhotos).where(eq(roomPhotos.id, id))
  return row
}

/**
 * Moves a photo to a room (null: none), and its lists not added yet with it, so their tasks go
 * there when added. One batch.
 */
async function setPhotoRoom(
  ctx: PluginContext,
  id: string,
  roomId: string | null,
): Promise<RoomPhotoRow> {
  const at = ctx.now().toISOString()
  const [moved] = await ctx.db.batch([
    ctx.db
      .update(roomPhotos)
      .set({ roomId, updatedAt: at })
      .where(eq(roomPhotos.id, id))
      .returning(),
    // A list's updated_at says when it was last worked on (SUGGESTION_OPEN_HOURS): left, so
    // moving an old photo opens no old list again.
    ctx.db
      .update(suggestions)
      .set({ roomId })
      .where(
        and(eq(suggestions.photoId, id), isNull(suggestions.addedAt), isNull(suggestions.closedAt)),
      ),
  ])
  const row = Array.isArray(moved) ? moved[0] : undefined
  if (row === undefined) throw photoGone()
  changed(ctx)
  return row
}

/** todo.placeRoomPhoto: a photo kept with another room, or none; a name not a room is refused. */
export async function placePhoto(
  ctx: PluginContext,
  id: string,
  room: string | null,
): Promise<RoomPhoto> {
  const roomId = roomIdIn(await allRooms(ctx), room)
  if ((await photoById(ctx, id)) === undefined) throw photoGone()
  const row = await setPhotoRoom(ctx, id, roomId)
  ctx.log.info({ photo: row.id, room: row.roomId }, 'room photo placed')
  return (await withSummaries(ctx, [row]))[0] ?? toRoomPhoto(row, '')
}

/** todo.removeRoomPhoto: the row and the blob, for good; its lists stay, without their photo. */
export async function removePhoto(ctx: PluginContext, id: string): Promise<boolean> {
  const row = await photoById(ctx, id)
  if (row === undefined) return false
  // The picture first (a blob is one row's: the same bytes are never two rows): a delete that
  // fails leaves the row for a retry, never a picture nothing points to.
  await ctx.blobs.delete(row.blobId)
  await ctx.db.batch([
    ctx.db.update(suggestions).set({ photoId: null }).where(eq(suggestions.photoId, id)),
    ctx.db.delete(roomPhotos).where(eq(roomPhotos.id, id)),
  ])
  ctx.log.info({ photo: id, bytes: row.bytes }, 'room photo deleted')
  changed(ctx)
  return true
}

const toRoomPhoto = (row: RoomPhotoRow, summary: string): RoomPhoto => ({
  id: row.id,
  roomId: row.roomId,
  at: row.createdAt,
  day: row.day,
  width: row.width,
  height: row.height,
  summary,
})

/** Each photo with the summary of the newest list made of it ("" when none was). */
async function withSummaries(ctx: PluginContext, rows: RoomPhotoRow[]): Promise<RoomPhoto[]> {
  if (rows.length === 0) return []
  const made = await ctx.db
    .select({ photoId: suggestions.photoId, summary: suggestions.summary })
    .from(suggestions)
    .where(
      inArray(
        suggestions.photoId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(desc(suggestions.createdAt), desc(suggestions.id))
  const newest = new Map<string, string>()
  for (const s of made) {
    if (s.photoId !== null && !newest.has(s.photoId)) newest.set(s.photoId, s.summary)
  }
  return rows.map((r) => toRoomPhoto(r, newest.get(r.id) ?? ''))
}

/** How many of the newest photos a described photo ("the garage photo") is looked for in. */
const MAX_ABOUT_PHOTOS = 20

/**
 * The newest kept photo whose own summary (of the newest list made from it) holds every word of
 * `about` as a whole word: "the garage photo" when no room is called Garage. Undefined when
 * none of the newest MAX_ABOUT_PHOTOS does. No AI: the summary is the one stored with the list.
 */
export async function photoAbout(
  ctx: PluginContext,
  about: readonly string[],
): Promise<RoomPhotoRow | undefined> {
  if (about.length === 0) return undefined
  const rows = await ctx.db
    .select()
    .from(roomPhotos)
    .orderBy(desc(roomPhotos.createdAt), desc(roomPhotos.id))
    .limit(MAX_ABOUT_PHOTOS)
  const hit = (await withSummaries(ctx, rows)).find((p) => {
    const said = new Set(captionWords(p.summary))
    return about.every((w) => said.has(w))
  })
  return hit === undefined ? undefined : rows.find((r) => r.id === hit.id)
}

/**
 * todo.roomPhotos: newest first. A room given answers that room's (a name not a room is
 * refused), null the photos in no room, and none every photo.
 */
export async function listPhotos(
  ctx: PluginContext,
  input: { room?: string | null | undefined; limit: number; offset: number },
): Promise<{ photos: RoomPhoto[]; total: number }> {
  let where: SQL | undefined
  if (input.room === null) where = isNull(roomPhotos.roomId)
  else if (input.room !== undefined) {
    where = eq(roomPhotos.roomId, roomIdIn(await allRooms(ctx), input.room) ?? '')
  }
  const [rows, [total]] = await Promise.all([
    ctx.db
      .select()
      .from(roomPhotos)
      .where(where)
      .orderBy(desc(roomPhotos.createdAt), desc(roomPhotos.id))
      .limit(input.limit)
      .offset(input.offset),
    ctx.db.select({ n: count() }).from(roomPhotos).where(where),
  ])
  return { photos: await withSummaries(ctx, rows), total: total?.n ?? 0 }
}

/** todo.roomPhoto: one photo's bytes for the widget, base64. */
export async function photoBytes(
  ctx: PluginContext,
  id: string,
): Promise<{ type: string; data: string }> {
  const row = await photoById(ctx, id)
  const blob = row === undefined ? null : await ctx.blobs.get(row.blobId)
  if (blob === null) throw photoGone()
  return { type: blob.type, data: Buffer.from(blob.data).toString('base64') }
}

/** Titles once each, whatever their case, in the order they came, at most MAX_LOOK_TITLES. */
function titles(all: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const title of all) {
    const key = title.trim().toLowerCase()
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    out.push(title)
    if (out.length === MAX_LOOK_TITLES) break
  }
  return out
}

/**
 * One kept photo: by its id, else a room's newest (by the room's id), else the newest of all;
 * undefined when there is none.
 */
export async function pickPhoto(
  ctx: PluginContext,
  input: { id?: string | undefined; roomId?: string | undefined },
): Promise<RoomPhotoRow | undefined> {
  if (input.id !== undefined) return await photoById(ctx, input.id)
  const [row] = await ctx.db
    .select()
    .from(roomPhotos)
    .where(input.roomId === undefined ? undefined : eq(roomPhotos.roomId, input.roomId))
    .orderBy(desc(roomPhotos.createdAt), desc(roomPhotos.id))
    .limit(1)
  return row
}

/**
 * Every task already made from a photo, so a later look never offers one twice: the tasks of
 * each list made from it, as each last stood, then every task put in its room since it was kept,
 * whatever became of it (open, done or taken off). A photo in no room has its lists, and every
 * task added from a photo since, in whatever room it was placed (a placed row leaves its list).
 */
export async function madeFrom(ctx: PluginContext, row: RoomPhotoRow): Promise<string[]> {
  const [lists, since] = await Promise.all([
    ctx.db
      .select({ tasks: suggestions.tasks })
      .from(suggestions)
      .where(eq(suggestions.photoId, row.id))
      .orderBy(desc(suggestions.createdAt), desc(suggestions.id)),
    ctx.db
      .select({ title: tasks.title })
      .from(tasks)
      .where(
        and(
          gte(tasks.createdAt, row.createdAt),
          row.roomId === null ? eq(tasks.source, 'photo') : eq(tasks.roomId, row.roomId),
        ),
      )
      .orderBy(desc(tasks.createdAt), desc(tasks.id))
      .limit(MAX_LOOK_TITLES),
  ])
  return titles([
    ...lists.flatMap((l) => storedTasks(l.tasks).map((t) => t.title)),
    ...since.map((t) => t.title),
  ])
}

/**
 * todo.lookAtRoomPhoto (ADR-0098): one kept photo for Silas to look at again, by its id, else a
 * room's newest (a name not a room is refused), else the newest of all. With it: its room, the
 * tasks already made from it (madeFrom), and the open tasks in its room, so nothing is offered
 * twice. The bytes go out as the SDK's `lookPhoto`, which the assistant's tool loop puts in
 * front of Claude; a picture larger than Claude takes is refused here, in words.
 */
export async function lookAtPhoto(
  ctx: PluginContext,
  input: { id?: string | undefined; room?: string | undefined },
): Promise<{
  photo: RoomPhoto
  roomName: string | null
  made: string[]
  open: string[]
  lookPhoto: { type: AiImageType; data: string }
}> {
  const rooms = await allRooms(ctx)
  const row = await pickPhoto(ctx, {
    id: input.id,
    roomId: input.room === undefined ? undefined : (roomIdIn(rooms, input.room) ?? ''),
  })
  if (row === undefined) {
    if (input.id !== undefined) throw photoGone()
    throw new ActionError(
      'no_photo',
      input.room === undefined ? 'No room photo is kept yet.' : 'No photo of that room is kept.',
      404,
    )
  }
  if (row.bytes > MAX_LOOK_PHOTO_BYTES || Math.max(row.width, row.height) > MAX_LOOK_PHOTO_SIDE) {
    throw new ActionError(
      'photo_too_large',
      'That photo is too large to look at again. A smaller one of the room can be sent.',
      422,
    )
  }
  const blob = await ctx.blobs.get(row.blobId)
  if (blob === null) throw photoGone()
  const photoId = row.id
  const roomId = row.roomId
  const [made, open] = await Promise.all([
    madeFrom(ctx, row),
    roomId === null ? Promise.resolve([]) : openTasks(ctx),
  ])
  ctx.log.info({ photo: photoId, bytes: blob.bytes, made: made.length }, 'room photo looked at')
  return {
    photo: (await withSummaries(ctx, [row]))[0] ?? toRoomPhoto(row, ''),
    roomName: rooms.find((r) => r.id === roomId)?.name ?? null,
    made,
    open: titles(open.filter((t) => t.roomId === roomId).map((t) => t.title)),
    // The type the bytes are, as the blob store told it: always one Claude reads.
    lookPhoto: { type: blob.type as AiImageType, data: Buffer.from(blob.data).toString('base64') },
  }
}

/** Each room's photo count and the day of its newest, for Room.photos and Room.lastPhotoDay. */
export async function photoCounts(
  ctx: PluginContext,
): Promise<Map<string, { photos: number; lastPhotoDay: string | null }>> {
  const rows = await ctx.db
    .select({ roomId: roomPhotos.roomId, n: sql<number>`count(*)`, day: max(roomPhotos.day) })
    .from(roomPhotos)
    .where(isNotNull(roomPhotos.roomId))
    .groupBy(roomPhotos.roomId)
  const out = new Map<string, { photos: number; lastPhotoDay: string | null }>()
  for (const r of rows)
    if (r.roomId !== null) out.set(r.roomId, { photos: r.n, lastPhotoDay: r.day })
  return out
}
