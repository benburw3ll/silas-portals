// Photos on the server (ADR-0041): every photo a door fetched reaches keepPhoto, before any claim,
// and is kept as a blob with a row, and as a plain file in the owner's folder when they set one
// (`cli plugins folder photos <folder>`). A photo with no caption is claimed as a fallback, so it
// goes nowhere else; the reply only says it was saved. No AI anywhere here.
import {
  ActionError,
  defineCommand,
  definePlugin,
  IMAGE_BLOB_TYPES,
  implement,
  OWN_FOLDER,
  READY,
  type IncomingPhoto,
  type PluginContext,
} from '@silas/sdk'
import { count, desc, eq, inArray } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { image, kept, list, remove, updated, type Item } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { photosGlance } from './glance.ts'
import { items } from './schema.ts'

/** A UUIDv7 (ADR-0020 rule 4): the time first, so ids sort by when they were made. */
function uuidv7(at: Date): string {
  const b = randomBytes(16)
  let ms = at.getTime()
  for (let i = 5; i >= 0; i--) {
    b[i] = ms % 256
    ms = Math.floor(ms / 256)
  }
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x70
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80
  const h = b.toString('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
}

/**
 * A kept photo's file name: when it came, in the owner's time zone, then four hex characters so
 * two in the same second differ ("2026-01-02 09.05.07-3fa1.jpg"). Sorts by time in a folder.
 */
export function fileNameOf(at: Date, timeZone: string, mediaType: string): string {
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
  return `${stamp}-${randomBytes(2).toString('hex')}.${EXTENSIONS[mediaType] ?? 'jpg'}`
}

const toItem = (r: typeof items.$inferSelect): Item => ({
  id: r.id,
  at: r.createdAt,
  day: r.day,
  mediaType: r.mediaType,
  width: r.width,
  height: r.height,
  bytes: r.bytes,
  caption: r.caption,
  fileName: r.fileName,
  inFolder: r.inFolder,
})

async function totalOf(ctx: PluginContext): Promise<number> {
  const [row] = await ctx.db.select({ n: count() }).from(items)
  return row?.n ?? 0
}

async function countOn(ctx: PluginContext, day: string): Promise<number> {
  const [row] = await ctx.db.select({ n: count() }).from(items).where(eq(items.day, day))
  return row?.n ?? 0
}

/**
 * Keeps a door's photo (ADR-0041): its bytes as a blob, a copy in the folders, and a row. The
 * same bytes again change nothing. True when it was new.
 */
export async function keep(photo: IncomingPhoto, ctx: PluginContext): Promise<boolean> {
  const blob = await ctx.blobs.put(photo.data, { types: IMAGE_BLOB_TYPES })
  const [known] = await ctx.db.select({ id: items.id }).from(items).where(eq(items.blobId, blob.id))
  if (known !== undefined) return false
  const now = ctx.now()
  const at = now.toISOString()
  const fileName = fileNameOf(now, ctx.owner().timeZone, blob.type)
  const results = await ctx.exports.write(fileName, photo.data)
  const inFolder = results.some((r) => r.folder === OWN_FOLDER && r.status !== 'failed')
  const id = uuidv7(now)
  const added = await ctx.db
    .insert(items)
    .values({
      id,
      blobId: blob.id,
      mediaType: blob.type,
      width: photo.width,
      height: photo.height,
      bytes: blob.bytes,
      caption: photo.caption,
      source: 'telegram',
      fileName,
      inFolder,
      day: ctx.dayOf(now),
      createdAt: at,
      updatedAt: at,
    })
    .onConflictDoNothing({ target: items.blobId })
    .returning({ id: items.id })
  if (added.length === 0) {
    // The same photo arrived twice at once and the other arrival's row won: its file is the
    // kept one, so this file would be one no row points to.
    await ctx.exports.remove(fileName)
    return false
  }
  ctx.log.info({ bytes: blob.bytes, inFolder }, 'photo kept')
  ctx.emit(updated, { total: await totalOf(ctx), at })
  ctx.emit(kept, { id, at })
  return true
}

/** The portal master's daily line (ADR-0025): how many photos came that day, from its table. */
const dailyLine = async (day: string, ctx: PluginContext) => {
  const n = await countOn(ctx, day)
  return n === 0 ? null : `${String(n)} photo${n === 1 ? '' : 's'} kept.`
}

/** "3 min ago"-free: the day and time a photo came, in the owner's time zone. */
const whenOf = (at: string, timeZone: string) =>
  new Date(at).toLocaleString('en-US', {
    timeZone,
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
  })

export default definePlugin({
  manifest,
  knows: { dailyLine },
  glance: photosGlance(dailyLine),
  status: () => READY,
  keepPhoto: async (photo, ctx) => {
    await keep(photo, ctx)
  },
  actions: [
    implement(list, async ({ limit, offset }, ctx) => {
      const rows = await ctx.db
        .select()
        .from(items)
        .orderBy(desc(items.createdAt), desc(items.id))
        .limit(limit)
        .offset(offset)
      return { items: rows.map(toItem), total: await totalOf(ctx) }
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
    implement(remove, async ({ ids }, ctx) => {
      const rows = await ctx.db.select().from(items).where(inArray(items.id, ids))
      if (rows.length > 0) {
        await ctx.db.delete(items).where(
          inArray(
            items.id,
            rows.map((r) => r.id),
          ),
        )
      }
      for (const r of rows) {
        // A blob is one row's: the same bytes are never two rows.
        await ctx.blobs.delete(r.blobId)
        await ctx.exports.remove(r.fileName)
      }
      const total = await totalOf(ctx)
      ctx.log.info({ deleted: rows.length }, 'photos deleted')
      if (rows.length > 0) ctx.emit(updated, { total, at: ctx.now().toISOString() })
      return { deleted: rows.length, total }
    }),
  ],
  events: [updated, kept],
  commands: [
    defineCommand({
      command: 'photos',
      description: 'How many photos are kept. Send a photo with no caption to keep it here',
      run: async (_arg, ctx) => {
        const total = await totalOf(ctx)
        const how = 'Send a photo with no caption to keep it here.'
        if (total === 0) return { text: `**Photos:** none kept yet. ${how}` }
        const [newest] = await ctx.db
          .select({ at: items.createdAt })
          .from(items)
          .orderBy(desc(items.createdAt))
          .limit(1)
        const when =
          newest === undefined ? '' : `, the newest ${whenOf(newest.at, ctx.owner().timeZone)}`
        return { text: `**Photos:** ${String(total)} kept${when}. ${how}` }
      },
      // A photo with no caption is the owner's "keep this" (ADR-0041): asked after every other
      // portal's claim, so an ask a portal has open still gets its answer.
      photo: {
        fallback: true,
        claim: (photo) => (photo.caption.trim() === '' ? '' : null),
        run: async (_arg, photo, ctx) => {
          // keepPhoto already kept it; this keeps it when that failed, and changes nothing else.
          await keep(photo, ctx)
          const today = await countOn(ctx, ctx.dayOf())
          return { text: `Saved to Photos (${String(today)} today).` }
        },
      },
    }),
  ],
  migrations: new URL('../migrations/', import.meta.url),
})
