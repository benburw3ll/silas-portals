// A room's photo sent to the bot (ADR-0057, #1099), with the fake AI client and the real path:
// the caption's room is found in the owner's words, the photo is kept with it, and the reply is
// the numbered list, waiting. A photo naming no room asks which, and its buttons add the list in
// that room. A made-up house and synthetic pictures only.
import {
  MAX_BUTTON_DATA_BYTES,
  type AiRequest,
  type CommandReply,
  type IncomingPhoto,
  type PluginDb,
} from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  Board,
  board,
  roomPhotos,
  type Room,
  type RoomPhoto,
  setRooms,
  suggestion,
} from '../contract.ts'
import plugin from '../server/index.ts'
import { nextAsk } from '../server/telegram.ts'
import { base64, png } from './synthetic-image.ts'

vi.mock('../server/patterns.ts', () => ({
  findPatterns: vi.fn(),
  topFinding: vi.fn(() => Promise.resolve(null)),
}))

const NOW = new Date('2026-03-02T09:00:00.000Z')
const REPLY = {
  space: 'desk',
  later: 'the shelves and the floor, then a deep clean',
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
/** What the fake AI answers next, and every request it got, across the contexts of one test. */
let answer: typeof REPLY
let asked: AiRequest[]
/** Minutes the clock has moved on since NOW. */
let minutes: number
const command = plugin.commands.find((c) => c.command === 'todo')
const ctxNow = () =>
  fakeContext({
    now: new Date(NOW.getTime() + minutes * 60_000),
    db,
    blobs,
    capped,
    json: (request) => {
      asked.push(request)
      return answer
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
  answer = REPLY
  asked = []
  minutes = 0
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
    // What comes after these, in Claude's one line.
    expect(reply?.text.split('\n').at(-1)).toBe(
      'After these: the shelves and the floor, then a deep clean.',
    )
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
    expect(reply?.text).toBe(
      '**Study** · photo kept. ⚠️ This would pass the daily AI cap of $1.00. It resets at midnight.',
    )
    expect(blobs.size).toBe(1)
  })
})

const NEXT = {
  space: 'desk',
  summary: 'A desk with papers on it.',
  tips: ['A tip a later round never keeps.'],
  tasks: [
    // One the owner has already: never taken twice.
    { title: 'sort the papers', minutes: 10, area: null },
    { title: 'Dust the shelves', minutes: 10, area: null },
    { title: 'Vacuum under the desk', minutes: 15, area: null },
  ],
  later: 'a deep clean of the drawers',
}
const texts = (reply: CommandReply | null | undefined) =>
  (reply?.buttons ?? []).flat().map((b) => b.text)
const button = (reply: CommandReply | null | undefined, text: string) =>
  (reply?.buttons ?? []).flat().find((b) => b.text === text)?.command ?? ''
/** The words sent with the photo on the fake AI's nth call. */
const wordsOf = (request: AiRequest | undefined) => {
  const content = request?.messages[0]?.content
  const parts = typeof content === 'string' || content === undefined ? [] : content
  return {
    image: parts[0]?.type === 'image' ? parts[0].data : '',
    text: parts[1]?.type === 'text' ? parts[1].text : '',
  }
}

describe('ready for the next five (#1512)', () => {
  it('reads the kept photo again with what was made, and an old button still answers', async () => {
    const first = await sendPhoto('todo, the Study', 4)
    const added = await press(button(first, 'Add these 2'))
    expect(added?.text).toBe('Added 2 tasks in **Study**.')
    expect(texts(added)).toEqual(['What now?', 'Ready for next 5?'])
    expect(fits(added)).toBe(true)
    // Pressed again later, the list's own button offers it too.
    const again = await press(button(first, 'Add these 2'))
    expect(again?.text).toBe('Those are on your list already.')
    expect(texts(again)).toEqual(['What now?', 'Ready for next 5?'])

    answer = NEXT
    const old = button(added, 'Ready for next 5?')
    const next = await press(old)
    expect(next?.text.split('\n')).toEqual([
      '**Study** · Next 2 from the photo.',
      '',
      '1. Dust the shelves (10 min)',
      '2. Vacuum under the desk (15 min)',
      '',
      'Nothing is on your list yet. Say what to change ("drop 2", "make 3 ten minutes") or "add them".',
      'After these: a deep clean of the drawers.',
    ])
    expect(texts(next)).toEqual(['Add these 2', 'Start the first one'])
    expect(fits(next)).toBe(true)
    // One more call: the same picture, and every task already made from it, as data.
    expect(asked).toHaveLength(2)
    const sent = wordsOf(asked[1])
    expect(sent.image).toBe(base64(png(8, 6, 4)))
    expect(sent.text).toContain('The owner says this room is: "Study"')
    expect(sent.text).toContain('This is a later round: give the next five.')
    expect(sent.text).toContain('Already made from this photo: ["Sort the papers","Wipe the desk"]')

    // While that list waits, the button answers it again: no call, no second list.
    const waiting = await press(old)
    expect(waiting?.text.split('\n')[0]).toBe('**Study** · These 2 are still waiting.')
    expect(texts(waiting)).toEqual(['Add these 2', 'Start the first one', 'Skip these, next 5'])
    expect(fits(waiting)).toBe(true)
    expect(asked).toHaveLength(2)

    expect((await press(button(next, 'Add these 2')))?.text).toBe('Added 2 tasks in **Study**.')
    const tasks = Board.parse(await act(board, {})).tasks
    // Both lists are on the board now, in the photo's room.
    expect(tasks.map((t) => t.title).sort()).toEqual([
      'Dust the shelves',
      'Sort the papers',
      'Vacuum under the desk',
      'Wipe the desk',
    ])
    expect(tasks.every((t) => t.roomId === studyId)).toBe(true)

    // Nothing more worth doing: one plain line, and nothing is stored. The first button, many
    // messages old by now, is the one pressed.
    answer = { ...NEXT, tasks: [], later: '' }
    const done = await press(old)
    expect(done?.text).toBe(
      '**Study** · That is everything I can see in this photo. Send a new one for a fresh list.',
    )
    expect(done?.buttons).toBeUndefined()
    expect(asked).toHaveLength(3)
    expect(wordsOf(asked[2]).text).toContain('"Dust the shelves","Vacuum under the desk"')
  })

  it('makes one call for two presses at once, and says a cap in one line', async () => {
    const first = await sendPhoto('todo, the Study', 5)
    const added = await press(button(first, 'Add these 2'))
    const next = button(added, 'Ready for next 5?')
    answer = NEXT
    const [a, b] = await Promise.all([press(next), press(next)])
    expect(a?.text).toBe(b?.text)
    expect(a?.text.split('\n')[0]).toBe('**Study** · Next 2 from the photo.')
    expect(asked).toHaveLength(2)

    await press(button(a, 'Add these 2'))
    capped = true
    const refused = await press(next)
    expect(refused?.text).toBe(
      '**Study** · ⚠️ This would pass the daily AI cap of $1.00. It resets at midnight.',
    )
    expect(texts(refused)).toEqual(['Ready for next 5?'])
    // A photo deleted since: its old button says so.
    expect((await press('/todo next 01900000-0000-7000-8000-000000000000'))?.text).toBe(
      'That photo is gone. Send me a new one of the room.',
    )
  })

  it('offers it under Done once the last photo task in the room is finished', async () => {
    const first = await sendPhoto('todo, the Study', 6)
    await press(button(first, 'Add these 2'))
    const [one, two] = Board.parse(await act(board, {})).tasks
    const still = await press(`/todo done ${one?.id ?? ''}`)
    expect(texts(still)).not.toContain('Ready for next 5?')
    const last = await press(`/todo done ${two?.id ?? ''}`)
    expect(last?.text.split('\n')[0]).toBe('✅ Done: **Wipe the desk**.')
    expect(texts(last)).toContain('Ready for next 5?')
    expect(fits(last)).toBe(true)
  })

  it('claims the typed ask, for the room it names or the newest photo, and nothing else', async () => {
    const claim = async (text: string) => await command?.claim?.(text, ctxNow())
    // No photo is kept yet: with no room named, the words are Silas's.
    expect(await claim('ready for next 5')).toBeNull()
    expect(await claim('next 5 from the Study photo')).toBe('next Study')

    await sendPhoto('todo, the Study', 7)
    for (const text of [
      'ready for next 5',
      "OK, I'm ready for the next five!",
      '5 more please',
      "let's do another 5",
      'Ready for next 5?',
    ]) {
      expect(await claim(text)).toBe('next')
    }
    for (const text of [
      'ready for next 5 from the study photo to do list',
      'Next five from the Study',
      'give me another 5 study tasks',
    ]) {
      expect(await claim(text)).toBe('next Study')
    }
    expect(await claim('next 5 from the photo')).toBe('next')
    // A photo described by what it shows, with no room of that name: found by its own summary.
    const {
      photos: [kept],
    } = (await act(roomPhotos, { limit: 5, offset: 0 })) as {
      photos: RoomPhoto[]
    }
    expect(await claim('ready for next 5 from the desk photo to do list')).toBe(
      `next ${kept?.id ?? ''}`,
    )
    // Anything else after "next 5" is not To-do's to answer.
    for (const text of [
      // With no room and no photo named, task words could mean the to-do list.
      'show me my next 5 tasks',
      'next 5 jobs',
      'next 5 on my list',
      'what are my next 5 meetings',
      'next 5 from the example hall photo',
      'next 50',
      'ready for next 5 and then remind me to call',
    ]) {
      expect(await claim(text)).toBeNull()
    }

    // The room named has that room's newest photo; the first list still waits here.
    const typed = await press('/todo next Study')
    expect(typed?.text.split('\n')[0]).toBe('**Study** · These 2 are still waiting.')
    expect((await press('/todo next Example Room'))?.text).toBe(
      'No photo of **Example Room** is kept. Send me one with the caption "todo Example Room".',
    )
    expect(asked).toHaveLength(1)

    // Done without adding them: "Skip these" reads on, the skipped ones counted as made. A cap
    // leaves the waiting list as it was.
    const skip = button(typed, 'Skip these, next 5')
    capped = true
    expect((await press(skip))?.text).toContain('⚠️')
    capped = false
    expect((await press('/todo next Study'))?.text).toContain('These 2 are still waiting.')
    answer = NEXT
    minutes = 5
    // A clock that moves on with every reading, as a real one does between two writes.
    let ticks = 0
    const ticking = Object.assign(ctxNow(), {
      now: () => new Date(NOW.getTime() + 5 * 60_000 + ticks++ * 1_000),
    })
    const past = await command?.run(skip.replace('/todo ', ''), ticking)
    expect(past?.text.split('\n')[0]).toBe('**Study** · Next 2 from the photo.')
    // The new list is the open one, for "drop 2" and the body's panel: the skipped one was put
    // away before it was stored, so it is not the newest changed.
    minutes = 6
    const { suggestion: open } = (await act(suggestion, {})) as {
      suggestion: { tasks: { title: string }[] } | null
    }
    expect(open?.tasks.map((t) => t.title)).toEqual(['Dust the shelves', 'Vacuum under the desk'])
    expect(wordsOf(asked.at(-1)).text).toContain('["Sort the papers","Wipe the desk"]')
    // The skipped list is put away: its old button adds nothing.
    expect((await press(button(typed, 'Add these 2')))?.text).toContain('was put away')
    expect(Board.parse(await act(board, {})).tasks).toEqual([])
  })

  it('keeps a new photo whose caption is the ask, and counts a placed task of a photo in no room', async () => {
    await sendPhoto('todo', 8)
    const { suggestion: first } = (await act(suggestion, {})) as {
      suggestion: { id: string } | null
    }
    // One row placed in a room from the body leaves the list; the rest is put on the list.
    await plugin.actions
      .find((a) => a.contract.name === 'todo.suggestionAdd')
      ?.run({ id: first?.id, only: [1], room: 'Study' }, ctxNow())
    await plugin.actions
      .find((a) => a.contract.name === 'todo.suggestionAdd')
      ?.run({ id: first?.id }, ctxNow())
    answer = NEXT
    await press('/todo next')
    expect(wordsOf(asked.at(-1)).text).toContain('"Sort the papers"')

    // A new photo captioned with the ask is a new room photo, never a read of the older one.
    answer = REPLY
    const fresh = await sendPhoto('next 5 from the Study', 9)
    expect(fresh?.text.split('\n')[0]).toBe('**Study** · photo kept. A desk with papers on it.')
    expect(wordsOf(asked.at(-1)).image).toBe(base64(png(8, 6, 9)))
    expect(await sendPhoto('look at this', 10)).toBeNull()
  })

  it('reads the ask from the words alone', () => {
    const rooms = [
      { id: 'r-1', name: 'Example Room' },
      { id: 'r-2', name: 'Study' },
    ]
    const ask = (text: string) => nextAsk(text, rooms)
    expect(ask('next 5 from the example room picture')).toEqual({ room: rooms[0], about: [] })
    expect(ask('Five more.')).toEqual({ room: null, about: [] })
    expect(ask('next 5 tasks')).toBeNull()
    expect(ask('next 5 things to do in the study')).toEqual({ room: rooms[1], about: [] })
    // Words no room has describe the photo, only beside "photo", and only a couple of them.
    expect(ask('next 5 from the hall photo')).toEqual({ room: null, about: ['hall'] })
    expect(ask('next 5 from the hall')).toBeNull()
    expect(ask('next 5 from the long example hall photo')).toBeNull()
    expect(nextAsk('next 5 to do', rooms)).toBeNull()
    expect(nextAsk('what should I do next', rooms)).toBeNull()
    expect(nextAsk('todo', rooms)).toBeNull()
  })
})
