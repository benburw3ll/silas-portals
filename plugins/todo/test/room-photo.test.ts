// A room's photo (ADR-0057, #1099) on a fake clock, for a made-up house: kept with its room and
// day whatever Claude does, read back newest first, deleted for good on the owner's word, and the
// list made of it worked out with tools that call no AI, then added only on the owner's OK, in
// that room. Synthetic pictures and the fake AI client only.
import type { ActionContract, PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import {
  addMany,
  board,
  fromPhoto,
  lookAtRoomPhoto,
  removeRoomPhoto,
  roomPhoto,
  roomPhotos,
  rooms,
  setRooms,
  suggestion,
  suggestionAdd,
  suggestionEdit,
} from '../contract.ts'
import plugin from '../server/index.ts'
import { suggestions } from '../server/schema.ts'
import { base64, png } from './synthetic-image.ts'

vi.mock('../server/patterns.ts', () => ({
  findPatterns: vi.fn(),
  topFinding: vi.fn(() => Promise.resolve(null)),
}))

// 2026-03-02 is a Monday; the fake owner's zone is UTC.
const MONDAY = Date.parse('2026-03-02T09:00:00.000Z')
const DAY_MS = 86_400_000
const REPLY = {
  space: 'desk',
  later: '',
  summary: 'A desk with papers on it.',
  tips: ['Start with the papers on the left.'],
  tasks: [
    { title: 'Sort the papers', minutes: 10, area: null },
    { title: 'Wipe the desk', minutes: 5, area: null },
    { title: 'Shelve the books', minutes: 15, area: null },
  ],
}
let db: PluginDb
let blobs: Map<string, Uint8Array>
/** What the fake AI does: answer the reply, or refuse as a reached cap does. */
let ai: 'answers' | 'capped'

/** A context `n` days (and `min` minutes) after Monday morning, on the same home. */
const on = (n: number, min = 0) =>
  fakeContext({
    now: new Date(MONDAY + n * DAY_MS + min * 60_000),
    db,
    blobs,
    capped: ai === 'capped',
    json: () => REPLY,
  }).ctx

/** Runs an action as core would: its input parsed by the contract first. */
async function run<I extends z.ZodType, O extends z.ZodType>(
  contract: ActionContract<I, O>,
  input: z.input<I>,
  ctx = on(0),
): Promise<z.output<O>> {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error(`no ${contract.name}`)
  return contract.output.parse(await found.run(contract.input.parse(input), ctx))
}

const photo = (seed: number, room?: string) => ({
  image: base64(png(8, 6, seed)),
  mediaType: 'image/png' as const,
  question: '',
  ...(room === undefined ? {} : { room }),
})

beforeEach(() => {
  db = testDb(plugin.migrations)
  blobs = new Map()
  ai = 'answers'
})

describe("a room's photos", () => {
  it('keeps each photo with its room and day, and reads them back newest first', async () => {
    const set = await run(setRooms, { rooms: ['Example Room', 'Study'] })
    const study = set.rooms[1]?.id
    const first = await run(fromPhoto, photo(1, 'Study'), on(0))
    const second = await run(fromPhoto, photo(2, 'study'), on(2))
    const loose = await run(fromPhoto, photo(3), on(3))
    expect([first.roomId, first.roomName, second.roomId, loose.roomId]).toEqual([
      study,
      'Study',
      study,
      null,
    ])
    // The same bytes again keep the one row there is.
    await run(fromPhoto, photo(1), on(4))
    expect(blobs.size).toBe(3)

    const inStudy = await run(roomPhotos, { room: 'Study' }, on(4))
    expect(inStudy.total).toBe(2)
    expect(
      inStudy.photos.map((p) => [p.id, p.roomId, p.day, p.width, p.height, p.summary]),
    ).toEqual([
      [second.photoId, study, '2026-03-04', 8, 6, 'A desk with papers on it.'],
      [first.photoId, study, '2026-03-02', 8, 6, 'A desk with papers on it.'],
    ])
    expect((await run(roomPhotos, { room: null }, on(4))).photos.map((p) => p.id)).toEqual([
      loose.photoId,
    ])
    expect((await run(roomPhotos, {}, on(4))).total).toBe(3)
    const r = (await run(rooms, { room: 'Study' }, on(4))).rooms[0]
    expect([r?.photos, r?.lastPhotoDay]).toEqual([2, '2026-03-04'])
    // The widget reads one picture's bytes back.
    expect(await run(roomPhoto, { id: first.photoId ?? '' })).toEqual({
      type: 'image/png',
      data: base64(png(8, 6, 1)),
    })

    // A name that is not a room is refused, never made, and nothing is kept.
    await expect(run(fromPhoto, photo(9, 'Example Attic'))).rejects.toMatchObject({
      code: 'unknown_room',
    })
    expect(blobs.size).toBe(3)
  })

  it('hands a kept photo back to look at, with what was made of it and what is open in its room (#1510)', async () => {
    await run(setRooms, { rooms: ['Example Room', 'Study'] })
    const first = await run(fromPhoto, photo(1, 'Study'), on(0))
    const second = await run(fromPhoto, photo(2, 'Study'), on(1))
    const loose = await run(fromPhoto, photo(3), on(2))
    // The first list is added in its room; one more task is open there, and one elsewhere.
    await run(suggestionAdd, { id: first.id }, on(2))
    await run(addMany, { tasks: [{ title: 'Dust the shelf' }], room: 'Study' }, on(2))
    await run(addMany, { tasks: [{ title: 'Example task' }], room: 'Example Room' }, on(2))

    // By id: the picture itself, its room, the list's tasks and the room's open tasks, once each.
    const byId = await run(lookAtRoomPhoto, { id: first.photoId ?? '' }, on(3))
    expect(byId.lookPhoto).toEqual({ type: 'image/png', data: base64(png(8, 6, 1)) })
    expect([byId.photo.id, byId.roomName, byId.photo.summary]).toEqual([
      first.photoId,
      'Study',
      'A desk with papers on it.',
    ])
    // Its list's tasks, then what was put in its room since it was kept (#1512): never the other
    // room's task.
    expect(byId.made).toEqual([
      'Sort the papers',
      'Wipe the desk',
      'Shelve the books',
      'Dust the shelf',
    ])
    // The room's open tasks, in the list's own order: never the other room's.
    expect([...byId.open].sort()).toEqual([
      'Dust the shelf',
      'Shelve the books',
      'Sort the papers',
      'Wipe the desk',
    ])

    // A room's newest, in any case; no id and no room is the newest of all, in no room here.
    const newest = await run(lookAtRoomPhoto, { room: 'study' }, on(3))
    expect(newest.photo.id).toBe(second.photoId)
    const last = await run(lookAtRoomPhoto, {}, on(3))
    expect([last.photo.id, last.roomName, last.open]).toEqual([loose.photoId, null, []])

    // A room with no photo, a name that is no room and a photo that is gone are said plainly.
    await expect(run(lookAtRoomPhoto, { room: 'Example Room' }, on(3))).rejects.toMatchObject({
      code: 'no_photo',
    })
    await expect(run(lookAtRoomPhoto, { room: 'Example Attic' }, on(3))).rejects.toMatchObject({
      code: 'unknown_room',
    })
    await run(removeRoomPhoto, { id: loose.photoId ?? '' }, on(3))
    await expect(run(lookAtRoomPhoto, { id: loose.photoId ?? '' }, on(3))).rejects.toMatchObject({
      code: 'not_found',
    })
    // Looking changes nothing and asks Claude nothing: it is a read tool.
    expect(lookAtRoomPhoto.mutates).toBe(false)
    expect(blobs.size).toBe(2)
  })

  it('keeps the photo when Claude cannot be asked, and deletes a photo and its picture for good', async () => {
    const made = await run(fromPhoto, photo(1))
    ai = 'capped'
    await expect(run(fromPhoto, photo(2))).rejects.toMatchObject({ code: 'ai_cap_reached' })
    const kept = await run(roomPhotos, {})
    expect(kept.total).toBe(2)
    expect(blobs.size).toBe(2)

    expect(await run(removeRoomPhoto, { id: made.photoId ?? '' })).toEqual({ removed: true })
    expect((await run(roomPhotos, {})).photos.map((p) => p.summary)).toEqual([''])
    expect(blobs.size).toBe(1)
    await expect(run(roomPhoto, { id: made.photoId ?? '' })).rejects.toMatchObject({
      status: 404,
    })
    // The list made of it stays, without its photo.
    expect((await run(suggestion, { id: made.id })).suggestion?.photoId).toBeNull()
  })
})

describe("a photo's list, worked out by talking", () => {
  it('changes the stored list and adds nothing, until the owner says to add it, in its room', async () => {
    const set = await run(setRooms, { rooms: ['Example Room', 'Study'] })
    const made = await run(fromPhoto, photo(1))
    expect((await run(suggestion, {})).suggestion?.id).toBe(made.id)

    // "Drop the second, make the third 10 minutes, add one, it's the study."
    const edited = await run(
      suggestionEdit,
      {
        drop: [2],
        change: [{ n: 3, minutes: 10 }],
        add: [{ title: 'Empty the bin' }],
        room: 'Study',
      },
      on(0, 5),
    )
    expect(edited.tasks.map((t) => [t.n, t.title, t.minutes])).toEqual([
      [1, 'Sort the papers', 10],
      [3, 'Shelve the books', 10],
      [4, 'Empty the bin', null],
    ])
    expect(edited.roomName).toBe('Study')
    // A dropped number is never given again, and a number the list doesn't have is refused.
    const again = await run(suggestionEdit, { drop: [4], add: [{ title: 'Open a window' }] })
    expect(again.tasks.map((t) => t.n)).toEqual([1, 3, 5])
    await expect(run(suggestionEdit, { drop: [2] })).rejects.toMatchObject({
      code: 'unknown_number',
    })
    // The photo went with the room, and nothing is on the to-do list yet.
    expect((await run(roomPhotos, { room: 'Study' })).total).toBe(1)
    expect((await run(board, {})).tasks).toEqual([])

    // The owner's OK: what is left, in the room, from the photo; the list is no longer open.
    const added = await run(suggestionAdd, { drop: [5] })
    const study = set.rooms[1]?.id
    expect(added.added.map((t) => [t.title, t.minutes, t.roomId, t.source])).toEqual([
      ['Sort the papers', 10, study, 'photo'],
      ['Shelve the books', 10, study, 'photo'],
    ])
    expect((await run(suggestion, {})).suggestion).toBeNull()
    // Asked again, nothing more is added, and it says so.
    await expect(run(suggestionAdd, { id: made.id })).rejects.toMatchObject({
      code: 'list_added',
    })
    expect((await run(board, {})).tasks).toHaveLength(2)

    // The room removed: its photo and the list made of it stay, in no room.
    await run(setRooms, { rooms: ['Example Room'] })
    expect((await run(roomPhotos, { room: null })).total).toBe(1)
    expect((await run(suggestion, { id: made.id })).suggestion?.roomId).toBeNull()
  })

  it('adds a few numbers at a time, where each goes, the rest waiting until none is left', async () => {
    const set = await run(setRooms, { rooms: ['Example Room', 'Study'] })
    const made = await run(fromPhoto, photo(1))
    // One on today, in no room: the rest wait on the open list by their own numbers.
    const first = await run(suggestionAdd, { only: [2] }, on(0, 1))
    expect(first.added.map((t) => [t.title, t.day, t.roomId])).toEqual([
      ['Wipe the desk', '2026-03-02', null],
    ])
    const open = (await run(suggestion, {}, on(0, 2))).suggestion
    expect([open?.id, open?.tasks.map((t) => t.n), open?.addedAt]).toEqual([made.id, [1, 3], null])
    // A room says where, not when: in the Backlog, in that room. A number gone is refused.
    const study = set.rooms[1]?.id
    const shelved = await run(suggestionAdd, { only: [3], day: null, room: 'Study' }, on(0, 3))
    expect(shelved.added.map((t) => [t.title, t.day, t.roomId])).toEqual([
      ['Shelve the books', null, study],
    ])
    await expect(run(suggestionAdd, { only: [2] }, on(0, 4))).rejects.toMatchObject({
      code: 'unknown_number',
    })
    // The last one placed closes the list.
    await run(suggestionAdd, { only: [1], day: '2026-03-03' }, on(0, 5))
    expect((await run(suggestion, {}, on(0, 6))).suggestion).toBeNull()
    expect((await run(suggestion, { id: made.id }, on(0, 6))).suggestion?.addedAt).not.toBeNull()
    expect((await run(board, {}, on(0, 6))).tasks).toHaveLength(3)
  })

  it('places a number once when two placements overlap, from one door or two', async () => {
    await run(fromPhoto, photo(1))
    // The same row twice before the first is answered: one task, and the second is refused.
    const twice = await Promise.allSettled([
      run(suggestionAdd, { only: [2] }, on(0, 1)),
      run(suggestionAdd, { only: [2] }, on(0, 1)),
    ])
    expect(twice.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
    expect((await run(board, {}, on(0, 2))).tasks.map((t) => t.title)).toEqual(['Wipe the desk'])
    // A row and then all of it at once: the second adds only what the first left, and closes it.
    await Promise.all([
      run(suggestionAdd, { only: [1], day: null }, on(0, 3)),
      run(suggestionAdd, {}, on(0, 3)),
    ])
    const titles = (await run(board, {}, on(0, 4))).tasks.map((t) => t.title)
    expect(titles.sort()).toEqual(['Shelve the books', 'Sort the papers', 'Wipe the desk'])
    expect((await run(suggestion, {}, on(0, 4))).suggestion).toBeNull()
  })

  it('answers no open list once the newest is added, never an older one of the same day', async () => {
    const older = await run(fromPhoto, photo(1), on(0))
    const newer = await run(fromPhoto, photo(2), on(0, 1))
    expect((await run(suggestion, {}, on(0, 2))).suggestion?.id).toBe(newer.id)
    await run(suggestionAdd, {}, on(0, 3))
    expect((await run(suggestion, {}, on(0, 4))).suggestion).toBeNull()
    // The older list is still reached by its own id, untouched.
    expect((await run(suggestion, { id: older.id }, on(0, 4))).suggestion?.addedAt).toBeNull()
  })

  it('numbers a list stored before numbers were kept by its places', async () => {
    const at = new Date(MONDAY).toISOString()
    await db.insert(suggestions).values({
      id: 'old-list',
      source: 'telegram',
      summary: 'A synthetic shelf.',
      tips: '[]',
      tasks: JSON.stringify([
        { title: 'Example task', minutes: 5, areaId: null },
        { title: 'Example task 2', minutes: null, areaId: null },
      ]),
      createdAt: at,
      updatedAt: at,
    })
    const open = await run(suggestion, {})
    expect(open.suggestion?.tasks.map((t) => t.n)).toEqual([1, 2])
    const edited = await run(suggestionEdit, { add: [{ title: 'Example task 3' }] })
    expect(edited.tasks.map((t) => t.n)).toEqual([1, 2, 3])
    // Last changed more than a day ago, it is no longer the open list.
    expect((await run(suggestion, {}, on(1, 1))).suggestion).toBeNull()
  })
})
