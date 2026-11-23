// A room's photo sent to the bot (ADR-0057, #1099), with the fake AI client and the real path:
// the caption's room is found in the owner's words, the photo is kept with it, and the reply is
// the numbered list, waiting. A photo naming no room asks which, and its buttons add the list in
// that room. A made-up house and synthetic pictures only.
import {
  ActionError,
  MAX_BUTTON_DATA_BYTES,
  type CommandReply,
  type IncomingPhoto,
  type PluginDb,
} from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Board, board, roomPhotos, type Room, type RoomPhoto, setRooms } from '../contract.ts'
import plugin from '../server/index.ts'
import { png } from './synthetic-image.ts'

vi.mock('../server/patterns.ts', () => ({
  findPatterns: vi.fn(),
  topFinding: vi.fn(() => Promise.resolve(null)),
}))

const NOW = new Date('2026-03-02T09:00:00.000Z')
const REPLY = {
  summary: 'A desk with papers on it.',
  tips: ['Start with the papers on the left.'],
  tasks: [
    { title: 'Sort the papers', minutes: 10, area: null },
    { title: 'Wipe the desk', minutes: 5, area: null },
  ],
}
let db: PluginDb
let blobs: Map<string, Uint8Array>
let capped: boolean
let studyId: string | undefined
const command = plugin.commands.find((c) => c.command === 'todo')
const ctxNow = () =>
  fakeContext({
    now: NOW,
    db,
    blobs,
    json: () => {
      if (capped) throw new ActionError('ai_cap', "Today's AI budget is spent.", 429)
      return REPLY
    },
  }).ctx
const act = async (contract: { name: string }, input: unknown) =>
  await plugin.actions.find((a) => a.contract === contract)?.run(input, ctxNow())

/** Sends a photo as core would: claimed first, then run with the claim's question. */
async function sendPhoto(caption: string, seed: number): Promise<CommandReply | null> {
  const photo: IncomingPhoto = {
    mediaType: 'image/png',
    data: png(8, 6, seed),
    width: 8,
    height: 6,
    caption,
  }
  const claim = command?.photo
  const question = await claim?.claim(photo, ctxNow())
  if (claim === undefined || question === null || question === undefined) return null
  return await claim.run(question, photo, ctxNow())
}
const press = async (button: string) => await command?.run(button.replace('/todo ', ''), ctxNow())
const fits = (reply: CommandReply | null | undefined) =>
  (reply?.buttons ?? [])
    .flat()
    .every((b) => new TextEncoder().encode(`wb:${b.command}`).length <= MAX_BUTTON_DATA_BYTES)

beforeEach(async () => {
  db = testDb(plugin.migrations)
  blobs = new Map()
  capped = false
  const set = (await act(setRooms, { rooms: ['Example Room', 'Study'] })) as { rooms: Room[] }
  studyId = set.rooms[1]?.id
})

describe("a room's photo in Telegram", () => {
  it('keeps it with the room the caption names and answers the list, with nothing added', async () => {
    const reply = await sendPhoto('for my todo this is the Study right now, suggest a list', 1)
    expect(reply?.text.split('\n').slice(0, 4)).toEqual([
      '**Study** · photo kept. A desk with papers on it.',
      '',
      '1. Sort the papers (10 min)',
      '2. Wipe the desk (5 min)',
    ])
    expect(reply?.text).toContain('Nothing is on your list yet.')
    expect(reply?.text).not.toContain('Which room is this?')
    expect(reply?.buttons?.flat().map((b) => b.text)).toEqual([
      'Add these 2',
      'Start the first one',
    ])
    expect(fits(reply)).toBe(true)
    const kept = (await act(roomPhotos, { room: 'Study', limit: 12, offset: 0 })) as {
      photos: RoomPhoto[]
    }
    expect(kept.photos.map((p) => [p.day, p.width, p.height])).toEqual([['2026-03-02', 8, 6]])
    expect(Board.parse(await act(board, {})).tasks).toEqual([])
  })

  it('asks which room when none is named, and its buttons add the list in the room picked', async () => {
    const reply = await sendPhoto('todo', 2)
    expect(reply?.text).toMatch(/^Photo kept\. /)
    expect(reply?.text).toMatch(/\nWhich room is this\?$/)
    const buttons = reply?.buttons?.flat() ?? []
    expect(buttons.map((b) => b.text)).toEqual([
      'Add these 2',
      'Start the first one',
      'Example Room',
      'Study',
    ])
    expect(fits(reply)).toBe(true)
    expect((await press(buttons[3]?.command ?? ''))?.text).toBe('Kept with **Study**.')
    expect((await press(buttons[0]?.command ?? ''))?.text).toBe('Added 2 tasks in **Study**.')
    const tasks = Board.parse(await act(board, {})).tasks
    expect(tasks.map((t) => [t.title, t.roomId, t.source])).toEqual([
      ['Sort the papers', studyId, 'photo'],
      ['Wipe the desk', studyId, 'photo'],
    ])
    // Pressed again, nothing more is added.
    expect((await press(buttons[0]?.command ?? ''))?.text).toBe('Those are on your list already.')
    // An old room button after the rooms changed: another room is now second, so it is refused.
    await act(setRooms, { rooms: ['Example Room', 'Example Hall'] })
    const stale = "That room isn't on the list now. Tell me which room it is."
    expect((await press(buttons[3]?.command ?? ''))?.text).toBe(stale)
  })

  it('keeps the photo and says why there is no list when Claude cannot be asked', async () => {
    capped = true
    const reply = await sendPhoto('todo, the Study', 3)
    expect(reply?.text).toBe("**Study** · photo kept. ⚠️ Today's AI budget is spent.")
    expect(blobs.size).toBe(1)
  })
})
