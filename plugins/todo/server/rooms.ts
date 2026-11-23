// Rooms (ADR-0055, point 8, #1097): where a task is, beside its category. The owner types the list
// once (todo.setRooms, the body's set-up step, or Silas); nothing makes a room but that list.
// - Each room's numbers are read, never stored: its open tasks, what was done in it lately, the
//   day one was last done, its kept photos (ADR-0057) and its quiet days, counted from the later of that day and the day
//   the room was set up. Quiet is quietDays >= the owner's roomQuietDays.
// - The cue (todo.quietRoom) is a master nudge that ships off. The daily job starts it for one
//   room a day at most, the quietest, and each room once per quiet spell: cuedAt marks it, and
//   only a task done there since frees it. The message names the room through nudgeText, from
//   this table. No AI anywhere here; logs hold ids and counts, never a room's name.
import { ActionError, type JobContext, type PluginContext, type PortalKnows } from '@silas/sdk'
import { and, eq, gte, inArray, isNotNull, max, sql } from 'drizzle-orm'
import { randomUUIDv7 } from 'node:crypto'
import { ROOM_DONE_DAYS, type Room } from '../contract.ts'
import { areaKey } from '../quick.ts'
import { photoCounts } from './room-photos.ts'
import { roomPhotos, rooms, suggestions, tasks } from './schema.ts'
import { getSettings } from './settings.ts'
import { daysBetween } from './smarts-util.ts'
import { allRooms, changed, findRoomIn, unknownRoom, type RoomRow } from './store.ts'
import { addDays } from './time.ts'

/** The nudge a quiet room starts; it ships off, like every nudge. */
export const QUIET_ROOM_NUDGE = 'todo.quietRoom'

interface Stats {
  open: number
  doneLately: number
  /** When a task in it was last done; null when none ever was. */
  lastDoneAt: string | null
  /** Its kept photos (ADR-0057), and the owner day of the newest. */
  photos: number
  lastPhotoDay: string | null
}

/** Each room's counts from its tasks and photos: four small grouped or bounded queries. */
async function roomStats(ctx: PluginContext, today: string): Promise<Map<string, Stats>> {
  const inRoom = isNotNull(tasks.roomId)
  const from = addDays(today, -(ROOM_DONE_DAYS - 1))
  const [open, last, recent, photos] = await Promise.all([
    ctx.db
      .select({ roomId: tasks.roomId, n: sql<number>`count(*)` })
      .from(tasks)
      .where(and(eq(tasks.status, 'open'), inRoom))
      .groupBy(tasks.roomId),
    ctx.db
      .select({ roomId: tasks.roomId, at: max(tasks.doneAt) })
      .from(tasks)
      .where(and(eq(tasks.status, 'done'), inRoom))
      .groupBy(tasks.roomId),
    // A day early, so a time zone ahead of UTC loses nothing; the owner day filters below.
    ctx.db
      .select({ roomId: tasks.roomId, doneAt: tasks.doneAt })
      .from(tasks)
      .where(
        and(
          eq(tasks.status, 'done'),
          inRoom,
          gte(tasks.doneAt, `${addDays(from, -1)}T00:00:00.000Z`),
        ),
      ),
    photoCounts(ctx),
  ])
  const out = new Map<string, Stats>()
  const of = (id: string) => {
    const found = out.get(id)
    if (found !== undefined) return found
    const fresh: Stats = { open: 0, doneLately: 0, lastDoneAt: null, photos: 0, lastPhotoDay: null }
    out.set(id, fresh)
    return fresh
  }
  for (const r of open) if (r.roomId !== null) of(r.roomId).open = r.n
  for (const r of last) if (r.roomId !== null) of(r.roomId).lastDoneAt = r.at
  for (const r of recent) {
    if (r.roomId === null || r.doneAt === null) continue
    if (ctx.dayOf(new Date(r.doneAt)) >= from) of(r.roomId).doneLately += 1
  }
  for (const [roomId, p] of photos) Object.assign(of(roomId), p)
  return out
}

/** A room's shape: its numbers, and quiet after `quietAfter` days with nothing done in it. */
function toRoom(
  ctx: PluginContext,
  row: RoomRow,
  stats: Stats | undefined,
  today: string,
  quietAfter: number,
): Room {
  const last = stats?.lastDoneAt ?? null
  const lastDoneDay = last === null ? null : ctx.dayOf(new Date(last))
  const setUp = ctx.dayOf(new Date(row.createdAt))
  const since = lastDoneDay !== null && lastDoneDay > setUp ? lastDoneDay : setUp
  const quietDays = Math.max(0, daysBetween(since, today))
  return {
    id: row.id,
    name: row.name,
    sort: row.sort,
    open: stats?.open ?? 0,
    doneLately: stats?.doneLately ?? 0,
    lastDoneDay,
    quietDays,
    quiet: quietDays >= quietAfter,
    photos: stats?.photos ?? 0,
    lastPhotoDay: stats?.lastPhotoDay ?? null,
  }
}

/** The rooms in the owner's order, each with its numbers, and their rows. */
export async function roomList(
  ctx: PluginContext,
  quietAfter?: number,
): Promise<{ rows: RoomRow[]; rooms: Room[]; quietAfter: number; stats: Map<string, Stats> }> {
  const rows = await allRooms(ctx)
  const after = quietAfter ?? (await getSettings(ctx)).roomQuietDays
  if (rows.length === 0) return { rows, rooms: [], quietAfter: after, stats: new Map() }
  const today = ctx.dayOf()
  const stats = await roomStats(ctx, today)
  return {
    rows,
    rooms: rows.map((r) => toRoom(ctx, r, stats.get(r.id), today, after)),
    quietAfter: after,
    stats,
  }
}

/** A room's name as the owner typed it: spaces collapsed, trimmed. */
const cleanName = (name: string) => name.replace(/\s+/g, ' ').trim()

/**
 * todo.setRooms: the whole list, in order. A name that is a room already (case and spacing
 * ignored) keeps its id and tasks, and takes the new spelling; a new one is added; a room left
 * out is removed and its tasks and photos stay, in no room. A name twice is one room. One batch.
 */
export async function setRooms(ctx: PluginContext, names: readonly string[]): Promise<Room[]> {
  const list: string[] = []
  const seen = new Set<string>()
  for (const raw of names) {
    const name = cleanName(raw)
    const key = areaKey(name)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    list.push(name)
  }
  const current = await allRooms(ctx)
  const at = ctx.now().toISOString()
  const kept = new Set<string>()
  const writes = list.map((name, sort) => {
    const found = current.find((r) => !kept.has(r.id) && areaKey(r.name) === areaKey(name))
    if (found === undefined) {
      return ctx.db.insert(rooms).values({
        id: randomUUIDv7(),
        name,
        sort,
        cuedAt: null,
        createdAt: at,
        updatedAt: at,
      })
    }
    kept.add(found.id)
    return ctx.db.update(rooms).set({ name, sort, updatedAt: at }).where(eq(rooms.id, found.id))
  })
  const gone = current.filter((r) => !kept.has(r.id)).map((r) => r.id)
  const removals =
    gone.length === 0
      ? []
      : [
          ctx.db
            .update(tasks)
            .set({ roomId: null, updatedAt: at })
            .where(inArray(tasks.roomId, gone)),
          // Its photos stay, in no room, as its tasks do; so do the lists made of them.
          ctx.db
            .update(roomPhotos)
            .set({ roomId: null, updatedAt: at })
            .where(inArray(roomPhotos.roomId, gone)),
          // A list's updated_at says when it was last worked on (SUGGESTION_OPEN_HOURS): left.
          ctx.db.update(suggestions).set({ roomId: null }).where(inArray(suggestions.roomId, gone)),
          ctx.db.delete(rooms).where(inArray(rooms.id, gone)),
        ]
  const [first, ...rest] = [...writes, ...removals]
  if (first !== undefined) await ctx.db.batch([first, ...rest])
  ctx.log.info(
    { rooms: list.length, added: list.length - kept.size, removed: gone.length },
    'rooms set',
  )
  changed(ctx)
  return (await roomList(ctx)).rooms
}

/** todo.renameRoom: a new name for one room; its tasks stay in it. */
export async function renameRoom(ctx: PluginContext, ref: string, name: string): Promise<Room> {
  const list = await allRooms(ctx)
  const row = findRoomIn(list, ref.trim())
  if (row === undefined) throw unknownRoom()
  const next = cleanName(name)
  if (next === '') throw new ActionError('blank_room', 'A room needs a name.')
  if (list.some((r) => r.id !== row.id && areaKey(r.name) === areaKey(next))) {
    throw new ActionError('room_exists', 'There is already a room by that name.', 409)
  }
  await ctx.db
    .update(rooms)
    .set({ name: next, updatedAt: ctx.now().toISOString() })
    .where(eq(rooms.id, row.id))
  ctx.log.info({ room: row.id }, 'room renamed')
  changed(ctx)
  const found = (await roomList(ctx)).rooms.find((r) => r.id === row.id)
  if (found === undefined) throw unknownRoom()
  return found
}

/**
 * The daily cue: the quietest room that has not been cued since a task was last done in it,
 * at most one a day. core holds the start while the owner has the nudge off (as it ships): then
 * nothing is marked, so the room can still be named once it is on.
 */
export async function cueQuietRoom(ctx: JobContext): Promise<void> {
  const { rows, rooms: list, stats } = await roomList(ctx)
  const today = ctx.dayOf()
  if (rows.some((r) => r.cuedAt !== null && ctx.dayOf(new Date(r.cuedAt)) === today)) return
  const free = (r: RoomRow) => {
    const last = stats.get(r.id)?.lastDoneAt ?? null
    return r.cuedAt === null || (last !== null && last > r.cuedAt)
  }
  const pick = list
    .filter((room) => room.quiet && rows.some((r) => r.id === room.id && free(r)))
    .sort((a, b) => b.quietDays - a.quietDays || a.sort - b.sort)[0]
  if (pick === undefined) {
    ctx.log.info({ rooms: list.length, quiet: list.filter((r) => r.quiet).length }, 'no room cued')
    return
  }
  const answer = await ctx.nudges.start(QUIET_ROOM_NUDGE, pick.id)
  // Started, or already running or ended today: it went out. Off or dodged: try another day.
  const sent = answer.started || answer.reason === 'running' || answer.reason === 'ended'
  if (sent) {
    const at = ctx.now().toISOString()
    await ctx.db.update(rooms).set({ cuedAt: at, updatedAt: at }).where(eq(rooms.id, pick.id))
  }
  ctx.log.info(
    {
      quietDays: pick.quietDays,
      started: answer.started,
      reason: answer.started ? null : answer.reason,
    },
    'quiet room cue',
  )
}

/**
 * todo.quietRoom's words at the moment it is sent: the room by name and its quiet days, plain and
 * kind. '' (skipped) when the room was removed or is no longer quiet; null for another nudge.
 */
export const nudgeText: NonNullable<PortalKnows['nudgeText']> = async (run, ctx) => {
  if (run.nudge !== QUIET_ROOM_NUDGE) return null
  const room = (await roomList(ctx)).rooms.find((r) => r.id === run.key)
  if (room?.quiet !== true) return ''
  const days = room.quietDays === 1 ? '1 day' : `${String(room.quietDays)} days`
  return `**${room.name}** has had nothing done in ${days}.`
}
