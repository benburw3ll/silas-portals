// Files on the server (ADR-0041, ADR-0078): every photo a door fetched reaches keepPhoto, before
// any claim, and every video and file reaches keepFile; each is kept as a blob with a row, and as
// a plain file in the owner's folder when they set one (`cli plugins folder photos <folder>`). A
// photo with no caption is claimed as a fallback, so it goes nowhere else; the reply only says it
// was saved. A file that isn't a photo or an MP4 is kept as opaque bytes: never opened, only
// handed back to be saved. A photo the owner adds in the widget is kept the same way, and one
// press there sends a kept photo to the chat, as the portal's own alert with the photo
// (ADR-0081). photos.look hands one kept photo back for Silas to look at again (ADR-0098): data
// only, as every tool's result is. No AI anywhere here.
import {
  ActionError,
  ANY_BLOB_TYPES,
  defineAlert,
  defineCommand,
  definePlugin,
  FILE_BLOB_TYPE,
  IMAGE_BLOB_TYPES,
  implement,
  isImageBlobType,
  MAX_LOOK_PHOTO_BYTES,
  MAX_LOOK_PHOTO_SIDE,
  OWN_FOLDER,
  READY,
  sniffImageType,
  type AlertPhotoType,
  type BlobType,
  type IncomingFile,
  type IncomingPhoto,
  type PluginContext,
  uuidv7,
} from '@silas/sdk'
import { count, desc, eq, inArray } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import {
  add,
  file,
  image,
  Kind,
  kept,
  list,
  look,
  MAX_ADD_BYTES,
  MAX_SEND_BYTES,
  remove,
  send,
  updated,
  type Item,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { photosGlance } from './glance.ts'
import { items } from './schema.ts'

/** What a door's non-video file may be kept as: a picture sent as a file, else opaque bytes. */
const NOT_VIDEO_TYPES: readonly BlobType[] = [...IMAGE_BLOB_TYPES, FILE_BLOB_TYPE]

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
}

/**
 * Extensions Windows runs on a double-click: a copy in the owner's folder never gets one, since
 * it carries no "downloaded from the internet" mark to warn first. Such a file is kept as `.bin`.
 */
const RUNS: ReadonlySet<string> = new Set(
  'exe com scr pif lnk url bat cmd ps1 psm1 vbs vbe js jse wsf wsh hta msi msp cpl reg jar appref-ms'.split(
    ' ',
  ),
)

/** A file's own extension from its name, letters and digits only, or "bin" (and for RUNS). */
export const extensionOf = (name: string): string => {
  const ext = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toLowerCase()
  return ext === undefined || RUNS.has(ext) ? 'bin' : ext
}

/**
 * A kept item's file name: when it came, in the owner's time zone, then eight hex characters so
 * two in the same second differ ("2026-01-02 09.05.07-3fa1c2d9.jpg"): with four, an album of ten
 * landing in one second shared a name once in about 1,500 albums, and the second file replaced
 * the first one's folder copy. Sorts by time in a folder. A file that isn't a photo or MP4 keeps
 * its own extension (`ext`), so it opens as what it is. Names already kept stay as they are.
 */
export function fileNameOf(at: Date, timeZone: string, mediaType: string, ext?: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at)
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
  const stamp = `${part('year')}-${part('month')}-${part('day')} ${part('hour')}.${part('minute')}.${part('second')}`
  return `${stamp}-${randomBytes(4).toString('hex')}.${ext ?? EXTENSIONS[mediaType] ?? 'jpg'}`
}

const toItem = (r: typeof items.$inferSelect): Item => ({
  id: r.id,
  kind: Kind.catch('file').parse(r.kind),
  at: r.createdAt,
  day: r.day,
  mediaType: r.mediaType,
  name: r.name,
  width: r.width,
  height: r.height,
  seconds: r.seconds,
  bytes: r.bytes,
  caption: r.caption,
  fileName: r.fileName,
  inFolder: r.inFolder,
})

async function totalOf(ctx: PluginContext): Promise<number> {
  const [row] = await ctx.db.select({ n: count() }).from(items)
  return row?.n ?? 0
}

/** How many of each kind are kept. */
async function countsOf(ctx: PluginContext): Promise<Record<Kind, number>> {
  const rows = await ctx.db.select({ kind: items.kind, n: count() }).from(items).groupBy(items.kind)
  const counts = { photo: 0, video: 0, file: 0 }
  for (const r of rows) counts[Kind.catch('file').parse(r.kind)] += r.n
  return counts
}

/** How many of each kind came on `day`. */
async function countsOn(ctx: PluginContext, day: string): Promise<Record<Kind, number>> {
  const rows = await ctx.db
    .select({ kind: items.kind, n: count() })
    .from(items)
    .where(eq(items.day, day))
    .groupBy(items.kind)
  const counts = { photo: 0, video: 0, file: 0 }
  for (const r of rows) counts[Kind.catch('file').parse(r.kind)] += r.n
  return counts
}

const NOUNS: Record<Kind, [string, string]> = {
  photo: ['photo', 'photos'],
  video: ['video', 'videos'],
  file: ['file', 'files'],
}

/** "2 photos and 1 file", or "" for none. */
export function countWords(counts: Record<Kind, number>): string {
  const parts = Kind.options.flatMap((k) => {
    const n = counts[k]
    return n === 0 ? [] : [`${String(n)} ${NOUNS[k][n === 1 ? 0 : 1]}`]
  })
  if (parts.length <= 1) return parts.join('')
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1) ?? ''}`
}

/** What one keep stores: the bytes and how the row describes them. */
interface Keeping {
  /** What the door said it is; a photo is stored only as an image. The bytes decide the tab. */
  kind: Kind
  data: Uint8Array
  name: string
  mediaType: string
  width: number
  height: number
  seconds: number
  caption: string
  /** Where it came from: the Telegram door unless said (`desktop` for one added in the widget). */
  source?: 'telegram' | 'desktop'
}

/** A kept item's id, and whether this keep made it. */
interface Kept {
  id: string
  isNew: boolean
}

/**
 * Keeps a photo, video or file (ADR-0041, ADR-0078): its bytes as a blob, a copy in the folders,
 * and a row. The same bytes again change nothing, and answer the row they are kept under.
 */
async function store(k: Keeping, ctx: PluginContext): Promise<Kept> {
  // An MP4 is a video only when Telegram says so: an .m4a or a .mov shares its `ftyp` header, and
  // the widget can't be sure to play those, so they are files.
  const types =
    k.kind === 'photo'
      ? IMAGE_BLOB_TYPES
      : k.mediaType === 'video/mp4'
        ? ANY_BLOB_TYPES
        : NOT_VIDEO_TYPES
  const blob = await ctx.blobs.put(k.data, { types })
  const [known] = await ctx.db.select({ id: items.id }).from(items).where(eq(items.blobId, blob.id))
  if (known !== undefined) return { id: known.id, isNew: false }
  const now = ctx.now()
  const at = now.toISOString()
  const opaque = blob.type === FILE_BLOB_TYPE
  // The tab follows the bytes: a picture sent as a file is a photo, an MP4 a video, and a
  // "video" in a form the widget can't play a file.
  const kind: Kind = opaque ? 'file' : blob.type === 'video/mp4' ? 'video' : 'photo'
  // A photo or MP4's type is its bytes'; any other file's is Telegram's word, kept to show only.
  const mediaType = opaque ? k.mediaType.slice(0, 120) : blob.type
  const fileName = fileNameOf(
    now,
    ctx.owner().timeZone,
    blob.type,
    opaque ? extensionOf(k.name) : undefined,
  )
  const results = await ctx.exports.write(fileName, k.data)
  const inFolder = results.some((r) => r.folder === OWN_FOLDER && r.status !== 'failed')
  const id = uuidv7(now)
  const added = await ctx.db
    .insert(items)
    .values({
      id,
      kind,
      blobId: blob.id,
      mediaType,
      name: k.name,
      seconds: k.seconds,
      width: k.width,
      height: k.height,
      bytes: blob.bytes,
      caption: k.caption,
      source: k.source ?? 'telegram',
      fileName,
      inFolder,
      day: ctx.dayOf(now),
      createdAt: at,
      updatedAt: at,
    })
    .onConflictDoNothing({ target: items.blobId })
    .returning({ id: items.id })
  if (added.length === 0) {
    // The same bytes arrived twice at once and the other arrival's row won: its file is the
    // kept one, so this file would be one no row points to.
    await ctx.exports.remove(fileName)
    const [winner] = await ctx.db
      .select({ id: items.id })
      .from(items)
      .where(eq(items.blobId, blob.id))
    return { id: winner?.id ?? id, isNew: false }
  }
  ctx.log.info({ kind, bytes: blob.bytes, inFolder }, 'item kept')
  ctx.emit(updated, { total: await totalOf(ctx), at })
  ctx.emit(kept, { id, at })
  return { id, isNew: true }
}

/** Keeps a door's photo (ADR-0041). True when it was new. */
export async function keep(photo: IncomingPhoto, ctx: PluginContext): Promise<boolean> {
  const { isNew } = await store(
    { kind: 'photo', name: '', seconds: 0, ...photo, mediaType: photo.mediaType },
    ctx,
  )
  return isNew
}

/** Keeps a door's video or file (ADR-0078) and says so in one line. */
export async function keepFile(f: IncomingFile, ctx: PluginContext): Promise<string> {
  const { isNew } = await store(f, ctx)
  const today = countWords(await countsOn(ctx, ctx.dayOf()))
  const noun = f.kind === 'video' ? 'video' : 'file'
  return isNew ? `Saved to Files (${today} today).` : `That ${noun} is in Files already.`
}

/** The portal master's daily line (ADR-0025): what came that day, by kind, from its table. */
const dailyLine = async (day: string, ctx: PluginContext) => {
  const words = countWords(await countsOn(ctx, day))
  return words === '' ? null : `${words} kept.`
}

/** "3 min ago"-free: the day and time a photo came, in the owner's time zone. */
const whenOf = (at: string, timeZone: string) =>
  new Date(at).toLocaleString('en-US', {
    timeZone,
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
  })

/**
 * A kept photo on its way to the phone (ADR-0081): the photo with one line, raised only by
 * `photos.send`, which only the owner's press in the widget calls. Nothing answers it, so core
 * closes it as it goes and the same photo can be sent again.
 */
const toPhone = defineAlert({
  name: 'photos.toPhone',
  title: 'Photo sent to the phone',
  description:
    'Sends a photo to the chat when you press Send to Telegram in Files. Nothing else sends it.',
  closeOnSend: true,
})

/** The types Telegram takes as a photo. */
const isSendable = (type: string): type is AlertPhotoType =>
  type === 'image/jpeg' || type === 'image/png'

export default definePlugin({
  manifest,
  knows: { dailyLine },
  glance: photosGlance(dailyLine),
  status: () => READY,
  keepPhoto: async (photo, ctx) => {
    await keep(photo, ctx)
  },
  keepFile,
  actions: [
    implement(list, async ({ kind, limit, offset }, ctx) => {
      const rows = await ctx.db
        .select()
        .from(items)
        .where(kind === undefined ? undefined : eq(items.kind, kind))
        .orderBy(desc(items.createdAt), desc(items.id))
        .limit(limit)
        .offset(offset)
      const counts = await countsOf(ctx)
      const total = kind === undefined ? counts.photo + counts.video + counts.file : counts[kind]
      return { items: rows.map(toItem), total, counts }
    }),
    implement(image, async ({ id }, ctx) => {
      const [row] = await ctx.db
        .select({ blobId: items.blobId })
        .from(items)
        .where(eq(items.id, id))
      const blob = row === undefined ? null : await ctx.blobs.get(row.blobId)
      if (blob === null) throw new ActionError('not_found', 'That photo is gone.', 404)
      return { type: blob.type, data: Buffer.from(blob.data).toString('base64') }
    }),
    // One kept photo back in front of Silas (ADR-0098): by its id, else the newest photo. Never
    // a video or a file: those are not opened by anyone but the owner.
    implement(look, async ({ id }, ctx) => {
      const [row] = await ctx.db
        .select()
        .from(items)
        .where(id === undefined ? eq(items.kind, 'photo') : eq(items.id, id))
        .orderBy(desc(items.createdAt), desc(items.id))
        .limit(1)
      if (row === undefined) {
        throw new ActionError(
          'not_found',
          id === undefined ? 'No photo is kept yet.' : 'That photo is gone.',
          404,
        )
      }
      if (row.kind !== 'photo') {
        throw new ActionError(
          'not_a_photo',
          'Only a photo can be looked at: a video or a file is never opened.',
          400,
        )
      }
      if (
        row.bytes > MAX_LOOK_PHOTO_BYTES ||
        Math.max(row.width, row.height) > MAX_LOOK_PHOTO_SIDE
      ) {
        throw new ActionError('photo_too_large', 'That photo is too large to look at again.', 422)
      }
      const blob = await ctx.blobs.get(row.blobId)
      if (blob === null || !isImageBlobType(blob.type)) {
        throw new ActionError('not_found', 'That photo is gone.', 404)
      }
      ctx.log.info({ photo: row.id, bytes: blob.bytes }, 'photo looked at')
      return {
        item: toItem(row),
        lookPhoto: { type: blob.type, data: Buffer.from(blob.data).toString('base64') },
      }
    }),
    implement(file, async ({ id }, ctx) => {
      const [row] = await ctx.db
        .select({ blobId: items.blobId, name: items.name, fileName: items.fileName })
        .from(items)
        .where(eq(items.id, id))
      const blob = row === undefined ? null : await ctx.blobs.get(row.blobId)
      if (row === undefined || blob === null) {
        throw new ActionError('not_found', 'That file is gone.', 404)
      }
      // Its bytes as they came, to be played (an MP4) or saved: never shown as a page.
      const name = row.name === '' ? row.fileName : row.name
      return { type: blob.type, name, data: Buffer.from(blob.data).toString('base64') }
    }),
    implement(add, async ({ data, width, height }, ctx) => {
      const bytes = Buffer.from(data, 'base64')
      const mediaType = sniffImageType(bytes)
      if (mediaType === null) {
        throw new ActionError(
          'not_a_photo',
          'That is not a photo: a JPEG, PNG, GIF or WebP is.',
          400,
        )
      }
      if (bytes.length > MAX_ADD_BYTES) {
        throw new ActionError('too_big', 'That photo is over 20 MB.', 400)
      }
      const got = await store(
        {
          kind: 'photo',
          data: bytes,
          name: '',
          mediaType,
          width,
          height,
          seconds: 0,
          caption: '',
          source: 'desktop',
        },
        ctx,
      )
      return { id: got.id, added: got.isNew, total: await totalOf(ctx) }
    }),
    implement(send, async ({ id, copy }, ctx) => {
      const [row] = await ctx.db
        .select({ blobId: items.blobId, kind: items.kind })
        .from(items)
        .where(eq(items.id, id))
      if (row === undefined) throw new ActionError('not_found', 'That photo is gone.', 404)
      if (row.kind !== 'photo') {
        throw new ActionError('not_a_photo', 'Only a photo can go to Telegram from here.', 400)
      }
      let photo: { mediaType: AlertPhotoType; data: Uint8Array }
      if (copy !== undefined) {
        // The widget's JPEG of a photo Telegram would refuse as it is: checked by its bytes.
        const data = Buffer.from(copy, 'base64')
        if (sniffImageType(data) !== 'image/jpeg' || data.length > MAX_SEND_BYTES) {
          throw new ActionError('invalid_copy', 'The copy must be a JPEG of at most 10 MB.', 400)
        }
        photo = { mediaType: 'image/jpeg', data }
      } else {
        const blob = await ctx.blobs.get(row.blobId)
        if (blob === null) throw new ActionError('not_found', 'That photo is gone.', 404)
        if (!isSendable(blob.type) || blob.bytes > MAX_SEND_BYTES) {
          throw new ActionError(
            'needs_copy',
            'Telegram takes a JPEG or PNG photo of at most 10 MB.',
            400,
          )
        }
        photo = { mediaType: blob.type, data: blob.data }
      }
      const status = await ctx.alerts.raise(toPhone, id, { text: 'Sent from Files.', photo })
      ctx.log.info({ status, copy: copy !== undefined, bytes: photo.data.length }, 'photo sent')
      return { status }
    }),
    implement(remove, async ({ ids }, ctx) => {
      const rows = await ctx.db.select().from(items).where(inArray(items.id, ids))
      // The files first, then the rows of the items whose bytes went: an item whose blob can't be
      // deleted (a file held open) keeps its row for the next try, and no blob or folder copy is
      // ever left with no row, which every later backup would carry.
      const gone: string[] = []
      for (const r of rows) {
        try {
          // A blob is one row's: the same bytes are never two rows.
          await ctx.blobs.delete(r.blobId)
          await ctx.exports.remove(r.fileName)
          gone.push(r.id)
        } catch (err) {
          const code = err instanceof Error && 'code' in err ? String(err.code) : 'unknown'
          ctx.log.warn({ item: r.id, error: code }, 'item delete failed')
        }
      }
      if (gone.length > 0) await ctx.db.delete(items).where(inArray(items.id, gone))
      const total = await totalOf(ctx)
      ctx.log.info({ deleted: gone.length, failed: rows.length - gone.length }, 'items deleted')
      if (gone.length > 0) ctx.emit(updated, { total, at: ctx.now().toISOString() })
      const failed = rows.length - gone.length
      if (failed > 0) {
        throw new ActionError(
          'delete_failed',
          `${String(failed)} of ${String(rows.length)} couldn't be deleted; try again.`,
          503,
        )
      }
      return { deleted: gone.length, total }
    }),
  ],
  events: [updated, kept],
  alerts: [toPhone],
  commands: [
    defineCommand({
      command: 'photos',
      description:
        'What Files keeps. Send a photo with no caption, a video or a file to keep it here',
      run: async (_arg, ctx) => {
        const total = await totalOf(ctx)
        const how = 'Send a photo with no caption, a video or a file to keep it here.'
        if (total === 0) return { text: `**Files:** none kept yet. ${how}` }
        const [newest] = await ctx.db
          .select({ at: items.createdAt })
          .from(items)
          .orderBy(desc(items.createdAt))
          .limit(1)
        const when =
          newest === undefined ? '' : `, the newest ${whenOf(newest.at, ctx.owner().timeZone)}`
        const words = countWords(await countsOf(ctx))
        return { text: `**Files:** ${words} kept${when}. ${how}` }
      },
      // A photo with no caption is the owner's "keep this" (ADR-0041): asked after every other
      // portal's claim, so an ask a portal has open still gets its answer.
      photo: {
        fallback: true,
        claim: (photo) => (photo.caption.trim() === '' ? '' : null),
        run: async (_arg, photo, ctx) => {
          // keepPhoto already kept it; this keeps it when that failed, and changes nothing else.
          await keep(photo, ctx)
          const today = countWords(await countsOn(ctx, ctx.dayOf()))
          return { text: `Saved to Files (${today} today).` }
        },
      },
    }),
  ],
  migrations: new URL('../migrations/', import.meta.url),
})
