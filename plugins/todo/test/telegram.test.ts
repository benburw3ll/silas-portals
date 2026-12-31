import {
  MAX_BUTTON_DATA_BYTES,
  type CommandReply,
  type IncomingPhoto,
  type PluginDb,
} from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Board, board, Shopping, shopping } from '../contract.ts'
import plugin from '../server/index.ts'
import { photoToList } from '../server/photo.ts'
import { saveSuggestion } from '../server/suggestions.ts'
import { claimsText, photoQuestion } from '../server/telegram.ts'

vi.mock('../server/photo.ts', () => ({ photoToList: vi.fn() }))
vi.mock('../server/patterns.ts', () => ({
  findPatterns: vi.fn(),
  topFinding: vi.fn(() => Promise.resolve(null)),
}))

/** A Monday; the fake owner's zone is UTC. */
const NOW = new Date('2026-03-02T09:00:00.000Z')
const TUESDAY = new Date('2026-03-03T09:00:00.000Z')
const SUGGESTION = '01900000-0000-7000-8000-000000000001'
const PHOTO = '01900000-0000-7000-8000-000000000002'
let db: PluginDb
const command = plugin.commands.find((c) => c.command === 'todo')
const sendAt = async (now: Date, arg: string) => {
  const { ctx } = fakeContext({ now, db })
  if (command === undefined) throw new Error('no /todo')
  return await command.run(arg, ctx)
}
const send = async (arg: string) => await sendAt(NOW, arg)
const boardNow = async (now = NOW) => {
  const found = plugin.actions.find((a) => a.contract === board)
  const { ctx } = fakeContext({ now, db })
  return Board.parse(await found?.run({}, ctx))
}
/** Every button's command fits Telegram's button data ("wb:" and the command). */
const fits = (reply: CommandReply) =>
  (reply.buttons ?? [])
    .flat()
    .every((b) => new TextEncoder().encode(`wb:${b.command}`).length <= MAX_BUTTON_DATA_BYTES)

beforeEach(() => {
  db = testDb(plugin.migrations)
})

describe('/todo', () => {
  it('quick adds a task with its block and area, and offers to start it', async () => {
    const reply = await send('add sort the mail 20m #home')
    expect(reply.text).toContain('**sort the mail** (20 min, home)')
    const b = await boardNow()
    expect(b.tasks).toMatchObject([{ title: 'sort the mail', minutes: 20, source: 'telegram' }])
    expect(b.areas.map((a) => a.name)).toEqual(['home'])
    expect(reply.buttons?.[0]?.[0]?.command).toBe(`/todo start ${b.tasks[0]?.id ?? ''}`)
    expect(fits(reply)).toBe(true)
  })

  it('shows the next pick with buttons that fit, then starts it', async () => {
    expect((await send('')).text).toContain('Nothing on the bench')
    // A minute apart, so the oldest is the next pick: two adds at one moment fall back on their
    // ids, whose order within a millisecond is random.
    await sendAt(new Date(NOW.getTime() - 60_000), 'add sort the mail 15m')
    await send('add water the plants')
    const reply = await send('')
    expect(reply.text).toContain('**Next:**')
    expect(reply.text).toContain('sort the mail')
    expect(reply.text).toContain('**On today**\n- 🩷 water the plants (15 min)')
    expect(reply.buttons?.flat().map((b) => b.text)).toEqual([
      'Start 15 min',
      'Just 5 min',
      'Not now',
      'Done',
    ])
    expect(fits(reply)).toBe(true)
    const started = await send(reply.buttons?.[0]?.[0]?.command.replace('/todo ', '') ?? '')
    expect(started.text).toBe("On it with you: **sort the mail**, 15 min. I'll ping at 09:15.")
  })

  it('pauses a break, offering Resume and End break, and the list says so', async () => {
    await send('break 5')
    const paused = await sendAt(new Date(NOW.getTime() + 2 * 60_000), 'pause')
    expect(paused.text).toBe('⏸ **Break**, paused, 3 min left.')
    expect(paused.buttons?.flat().map((b) => b.text)).toEqual(['Resume', 'End break'])
    const list = await sendAt(new Date(NOW.getTime() + 30 * 60_000), '')
    expect(list.text).toContain('⏸ **Break**, paused, 3 min left.')
    expect(list.buttons?.flat().map((b) => b.text)).toEqual(['Resume', 'End break'])
    expect(fits(list)).toBe(true)
  })

  it("answers today's list: open, the carried ones as one group to settle, done today, and the Backlog", async () => {
    // A minute apart: "oldest first" below needs each add at its own time, since two at one
    // moment fall back on their ids, whose order within a millisecond is random.
    let minute = 0
    const monday = async (arg: string) =>
      await command?.run(
        arg,
        fakeContext({ now: new Date(NOW.getTime() + minute++ * 60_000), db }).ctx,
      )
    await monday('add Example task A')
    await monday('add Example task B')
    expect((await monday('add Example task C backlog'))?.text).toContain(', in the Backlog.')
    expect((await monday('add Example task D tomorrow'))?.text).toContain(', for tomorrow.')
    expect((await monday('add Example task G 10m fri'))?.text).toContain(
      '**Example task G** (10 min, Other), for Friday.',
    )

    const done = await sendAt(TUESDAY, 'add Example task E')
    await sendAt(TUESDAY, done.buttons?.[0]?.[0]?.command.replace('/todo start', 'done') ?? '')
    await sendAt(TUESDAY, 'add Example task F')
    const today = await sendAt(TUESDAY, '')
    expect(today.text).toBe(
      [
        '**Next:** 🩷 Example task D (15 min)',
        '',
        '**On today**',
        '- 🩷 Example task F (15 min)',
        '',
        '**Carried over**',
        '- 🩷 Example task A (15 min)',
        '- 🩷 Example task B (15 min)',
        '',
        '**Done today**',
        '- ✓ Example task E',
      ].join('\n'),
    )
    expect(today.buttons?.slice(1).map((row) => row.map((b) => [b.text, b.command]))).toEqual([
      [
        ['Not now', expect.stringMatching(/^\/todo skip /)],
        ['Done', expect.any(String)],
      ],
      [
        ['Keep all', '/todo settle keep'],
        ['Backlog all', '/todo settle backlog'],
      ],
      [['Backlog', '/todo backlog']],
    ])
    expect(fits(today)).toBe(true)

    // Backlog all: the carried group goes, in one press.
    const settled = await sendAt(TUESDAY, 'settle backlog')
    expect(settled.text).toMatch(/^In the Backlog\.\n/)
    expect(settled.text).not.toContain('Carried over')

    // The Backlog, oldest first, each with its timer length and a start button.
    const backlog = await sendAt(TUESDAY, 'backlog')
    expect(backlog.text).toBe(
      [
        '📥 **Backlog**',
        '- 🩷 Example task A (15 min)',
        '- 🩷 Example task B (15 min)',
        '- 🩷 Example task C (15 min)',
      ].join('\n'),
    )
    expect(backlog.buttons?.map((row) => row[0]?.text)).toEqual([
      '▶ 15 min · Example task A',
      '▶ 15 min · Example task B',
      '▶ 15 min · Example task C',
      "Today's list",
    ])
    expect(fits(backlog)).toBe(true)
    const started = await sendAt(
      TUESDAY,
      backlog.buttons?.[0]?.[0]?.command.replace('/todo ', '') ?? '',
    )
    expect(started.text).toContain('On it with you: **Example task A**, 15 min.')
    // Started from the Backlog, it stays there.
    const b = await boardNow(TUESDAY)
    expect(b.tasks.find((t) => t.title === 'Example task A')?.day).toBeNull()

    // An old button's command still answers: Not now on today's next pick.
    const skipped = await sendAt(TUESDAY, `skip ${b.next[0] ?? ''}`)
    expect(skipped.text).toMatch(/^Okay, later\./)
  })

  it("adds no copy of an open task from /todo add or a photo's list, and names it (#1095)", async () => {
    await send('add Example task 15m #home')
    const again = await send('add example   TASK tomorrow')
    expect(again.text).toBe('Already on the list: 🩷 **Example task** (15 min, home).')
    await saveSuggestion(fakeContext({ now: NOW, db }).ctx, {
      id: SUGGESTION,
      source: 'telegram',
      summary: 'A synthetic desk.',
      tips: [],
      tasks: [
        { title: 'Example task', minutes: 10, areaId: null },
        { title: 'Example task 2', minutes: 5, areaId: null },
      ],
      photoId: null,
      roomId: null,
    })
    const photo = await send(`addphoto ${SUGGESTION}`)
    expect(photo.text).toBe('Added 1 task. **Example task** is already on the list.')
    expect((await boardNow()).tasks.map((t) => [t.title, t.minutes])).toEqual([
      ['Example task', 15],
      ['Example task 2', 5],
    ])
  })

  it('starts nothing on a second "Add and start the first", even once that task is done', async () => {
    await saveSuggestion(fakeContext({ now: NOW, db }).ctx, {
      id: SUGGESTION,
      source: 'telegram',
      summary: 'A synthetic desk.',
      tips: [],
      tasks: [{ title: 'Example task', minutes: 10, areaId: null }],
      photoId: null,
      roomId: null,
    })
    const first = await send(`addphoto ${SUGGESTION} go`)
    expect(first.text).toContain('Added 1 task.')
    const started = (await boardNow()).running
    expect(started).toMatchObject({ title: 'Example task' })
    await send('stop done')
    const again = await send(`addphoto ${SUGGESTION} go`)
    expect(again.text).toBe('Those are on your list already.')
    const b = await boardNow()
    expect(b.running).toBeNull()
    expect(b.tasks.map((t) => [t.title, t.status])).toEqual([['Example task', 'done']])
  })

  it('adds to the shopping list in one line, then lists it with a tick button per line', async () => {
    const added = await send('shop add milk, eggs x2')
    expect(added.text).toContain('Added: milk, eggs ×2.')
    const found = plugin.actions.find((a) => a.contract === shopping)
    const list = Shopping.parse(await found?.run({}, fakeContext({ now: NOW, db }).ctx))
    expect(list.items.map((i) => [i.name, i.quantity])).toEqual([
      ['milk', 1],
      ['eggs', 2],
    ])
    // "shopping list" sent alone answers /todo shop.
    expect(await command?.claim?.('Shopping list', fakeContext({ now: NOW, db }).ctx)).toBe('shop')
    const reply = await send('shop')
    expect(reply.text).toContain('- eggs ×2')
    expect(reply.buttons?.flat().map((b) => b.command)).toEqual(
      list.items.map((i) => `/todo shop got ${i.id}`),
    )
    expect(fits(reply)).toBe(true)
    const got = await send(reply.buttons?.[0]?.[0]?.command.replace('/todo ', '') ?? '')
    expect(got.text).toContain('✅ Got **milk**.')
    expect(got.buttons?.flat().map((b) => b.text)).toEqual(['✓ eggs ×2'])
  })

  it("shows each line's cheapest store and price, and Look up prices when some have none", async () => {
    await send('shop add oat milk x2, jam')
    const compared = (input: unknown) => {
      const [first, second] = (input as { items: { name: string }[] }).items
      return {
        items: [
          {
            name: first?.name,
            cheapest: {
              store: 'Store A',
              landed: { minor: 279, currency: 'USD' },
              url: null,
              source: 'purchase',
              seenAt: NOW.toISOString(),
            },
            fresh: true,
            hunt: null,
          },
          { name: second?.name, cheapest: null, fresh: false, hunt: null },
        ],
        stores: [],
        budget: { quickHuntsLeft: 2 },
      }
    }
    const { ctx } = fakeContext({ now: NOW, db, calls: { 'deals.compare': compared } })
    const reply = await command?.run('shop', ctx)
    expect(reply?.text).toMatch(/- oat milk ×2 · Store A .*5\.58\n- jam$/)
    expect(reply?.buttons?.flat().at(-1)).toEqual({
      text: 'Look up prices',
      command: '/todo shop lookup',
    })
  })

  it('claims only the bare words, never a sentence', () => {
    for (const w of ['todo', 'To Do', 'to-do', 'TASKS', ' tasks ']) expect(claimsText(w)).toBe(true)
    for (const w of ['todo list', 'what are my tasks', 'todos', 'task']) {
      expect(claimsText(w)).toBe(false)
    }
  })
})

describe("a photo with To-do's caption", () => {
  it('is claimed by its first word, the rest being the question, or by the list named anywhere', () => {
    expect(photoQuestion('todo')).toBe('')
    expect(photoQuestion('To-do: where do I start?')).toBe('where do I start?')
    expect(photoQuestion('tasks for this desk')).toBe('for this desk')
    expect(photoQuestion('to do')).toBe('')
    expect(photoQuestion('')).toBeNull()
    expect(photoQuestion('todos here')).toBeNull()
    // Named anywhere (ADR-0057, point 8): the whole caption is the question.
    const owner = 'for my todo this is the Study right now, suggest a list'
    expect(photoQuestion(owner)).toBe(owner)
    expect(photoQuestion('my todo list')).toBe('my todo list')
    expect(photoQuestion('put this on my to do list')).toBe('put this on my to do list')
    // "to do" alone inside a sentence is not enough.
    expect(photoQuestion('what to do about this?')).toBeNull()
  })

  it('answers the numbered tasks, then tips, with buttons to add them or start the first', async () => {
    const at = NOW.toISOString()
    vi.mocked(photoToList).mockResolvedValue({
      photo: {
        id: PHOTO,
        blobId: 'synthetic',
        roomId: null,
        day: '2026-03-02',
        mediaType: 'image/png',
        width: 1,
        height: 1,
        bytes: 3,
        source: 'telegram',
        createdAt: at,
        updatedAt: at,
      },
      again: false,
      advice: {
        id: SUGGESTION,
        at,
        summary: 'A desk with papers on it.',
        tips: ['Start with the papers on the left.'],
        tasks: [
          { n: 1, title: 'sort the papers', minutes: 10, areaId: null },
          { n: 2, title: 'wipe the desk', minutes: 5, areaId: null },
        ],
        photoId: PHOTO,
        roomId: null,
        roomName: null,
        addedAt: null,
      },
      later: '',
      error: null,
    })
    const photo: IncomingPhoto = {
      mediaType: 'image/png',
      data: new Uint8Array([1, 2, 3]),
      width: 1,
      height: 1,
      caption: 'todo where do I start?',
    }
    const { ctx } = fakeContext({ now: NOW, db })
    const claim = command?.photo
    const arg = await claim?.claim(photo, ctx)
    expect(arg).toBe('where do I start?')
    const reply = await claim?.run(arg ?? '', photo, ctx)
    expect(vi.mocked(photoToList)).toHaveBeenCalledWith(ctx, {
      data: photo.data,
      width: 1,
      height: 1,
      question: 'where do I start?',
      source: 'telegram',
      roomId: null,
    })
    // The list first (chat memory keeps a reply's first 500 characters), then the tips; no
    // rooms are set up, so no room is asked for.
    expect(reply?.text).toBe(
      [
        'Photo kept. A desk with papers on it.',
        '',
        '1. sort the papers (10 min)',
        '2. wipe the desk (5 min)',
        '',
        '- Start with the papers on the left.',
        '',
        'Nothing is on your list yet. Say what to change ("drop 2", "make 3 ten minutes") or "add them".',
      ].join('\n'),
    )
    expect(reply?.buttons?.flat().map((b) => b.command)).toEqual([
      `/todo addphoto ${SUGGESTION}`,
      `/todo addphoto ${SUGGESTION} go`,
    ])
    expect(reply === undefined ? false : fits(reply)).toBe(true)
  })
})
