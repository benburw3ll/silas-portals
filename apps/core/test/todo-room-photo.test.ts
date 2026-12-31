// #1099 (ADR-0057): a room's photo sent to the bot becomes a list worked out by talking with Silas.
// The photo is claimed by To-do and kept with its room; a plain follow-up message changes the
// stored list through todo_suggestionEdit and adds nothing; only a message that says to add it
// puts the tasks on the list, in that room. Core's scripted fake AI, the fake Telegram client, the
// real To-do portal, a made-up house and a synthetic picture only.
//
// #1510 (ADR-0098): days later Silas looks at the kept photo again (todo_lookAtRoomPhoto puts the
// picture itself in the tool's result), and what he then adds waits for Run and lands beside the
// tasks already there.
import type Anthropic from '@anthropic-ai/sdk'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import todoPlugin from '../../../plugins/todo/server/index.ts'
import type { FakeReply } from '../src/ai/fake-client.ts'
import { registerHeld } from '../src/confirm/held.ts'
import { ConfirmService } from '../src/confirm/service.ts'
import { toolName } from '../src/plugins/tools.ts'
import type { TgPhotoSize } from '../src/telegram/client.ts'
import { PluginCommands } from '../src/telegram/commands.ts'
import { TelegramDispatch } from '../src/telegram/dispatch.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { silentLogger, testApp } from './helpers.ts'

const CHAT = 4242
const signal = () => new AbortController().signal

/** A synthetic PNG: its signature and an 8 × 6 IHDR, then a few made-up bytes. */
function png(): Uint8Array {
  const out = new Uint8Array(41)
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  out.set([0, 0, 0, 8, 0, 0, 0, 6, 8, 2, 0, 0, 0], 16)
  for (let i = 29; i < out.length; i++) out[i] = i
  return out
}

/** What the photo's one capped call answers, as structured output. */
const LIST = {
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

let ids = 0
const use = (action: string, input: unknown): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name: toolName(action),
  input,
  caller: { type: 'direct' },
})

let blobsDir = ''
afterEach(() => {
  if (blobsDir !== '') rmSync(blobsDir, { recursive: true, force: true })
})

describe("a room's photo worked out with Silas (#1099)", () => {
  it('changes the list on a follow-up, adds nothing, and adds it in the room only on the OK', async () => {
    blobsDir = mkdtempSync(join(tmpdir(), 'todo-room-photo-'))
    const turns: FakeReply[] = []
    const t = await testApp({
      plugins: [todoPlugin],
      blobsDir,
      // The photo's call asks for structured output; Silas's turns follow the script.
      respond: (params) =>
        params.output_config?.format === undefined
          ? (turns.shift() ?? { text: 'Noted.' })
          : { text: JSON.stringify(LIST) },
    })
    expect((await t.host.call('todo.setRooms', { rooms: ['Example Room', 'Study'] })).ok).toBe(true)
    const client = new FakeTelegramClient()
    const dispatch = new TelegramDispatch({
      client,
      assistant: t.assistant,
      log: silentLogger(),
      commands: new PluginCommands(t.host, silentLogger()),
    })
    const data = png()
    client.files.set('p', { data, reportedSize: data.length })
    const size: TgPhotoSize = { file_id: 'p', width: 8, height: 6, file_size: data.length }
    const rows = (sql: string) => t.db.sqlite.prepare(sql).all() as Record<string, unknown>[]

    // The photo: To-do claims it, keeps it in the room its caption names, and answers the list.
    await dispatch.photo(
      CHAT,
      { sizes: [size], caption: 'for my todo this is the Study right now, suggest a list' },
      signal(),
    )
    expect(client.delivered.at(-1)?.text).toMatch(
      /^<b>Study<\/b> · photo kept\. A desk with papers on it\.\n\n1\. Sort the papers \(10 min\)\n2\. Wipe the desk/,
    )
    const study = rows(`select id from todo_rooms where name = 'Study'`)[0]?.id
    expect(rows('select room_id from todo_room_photos')).toEqual([{ room_id: study }])
    expect(rows('select count(*) as n from todo_tasks')).toEqual([{ n: 0 }])

    // A plain follow-up: Silas changes the stored list, and nothing is added.
    turns.push(
      { content: [use('todo.suggestionEdit', { drop: [2], change: [{ n: 3, minutes: 10 }] })] },
      { text: 'Done: 1. Sort the papers, 3. Shelve the books. Nothing is added yet.' },
    )
    await dispatch.message(CHAT, 'drop the second one and make the third ten minutes', signal())
    const [stored] = rows('select tasks from todo_suggestions')
    expect(JSON.parse(String(stored?.tasks))).toEqual([
      { n: 1, title: 'Sort the papers', minutes: 10, areaId: null },
      { n: 3, title: 'Shelve the books', minutes: 10, areaId: null },
    ])
    expect(rows('select count(*) as n from todo_tasks')).toEqual([{ n: 0 }])
    // Silas saw the list in the photo's reply, which chat memory kept as a note.
    const asked = JSON.stringify(t.fakeAi.requests.at(-2)?.messages)
    expect(asked).toContain('1. Sort the papers (10 min)')

    // The owner's OK: the list as it now stands goes on the to-do list, in the photo's room.
    turns.push(
      { content: [use('todo.suggestionAdd', {})] },
      { text: 'Added two tasks in the Study.' },
    )
    await dispatch.message(CHAT, 'add them', signal())
    expect(rows('select title, room_id, source from todo_tasks order by created_at')).toEqual([
      { title: 'Sort the papers', room_id: study, source: 'photo' },
      { title: 'Shelve the books', room_id: study, source: 'photo' },
    ])
    expect(client.delivered.at(-1)?.text).toBe('Added two tasks in the Study.')
  })

  it('looks at the kept photo again, and what it adds waits for Run beside the tasks there (#1510)', async () => {
    blobsDir = mkdtempSync(join(tmpdir(), 'todo-room-photo-'))
    const turns: FakeReply[] = []
    const t = await testApp({
      plugins: [todoPlugin],
      blobsDir,
      respond: (params) =>
        params.output_config?.format === undefined
          ? (turns.shift() ?? { text: 'Noted.' })
          : { text: JSON.stringify(LIST) },
    })
    expect((await t.host.call('todo.setRooms', { rooms: ['Example Room', 'Study'] })).ok).toBe(true)
    const client = new FakeTelegramClient()
    const log = silentLogger()
    const confirms = new ConfirmService({ db: t.db, client, log })
    registerHeld(confirms, { host: t.host, may: (a) => t.assistant.may(a), log })
    const dispatch = new TelegramDispatch({
      client,
      assistant: t.assistant,
      log,
      commands: new PluginCommands(t.host, log),
      confirms,
    })
    const data = png()
    client.files.set('p', { data, reportedSize: data.length })
    const size: TgPhotoSize = { file_id: 'p', width: 8, height: 6, file_size: data.length }
    const rows = (sql: string) => t.db.sqlite.prepare(sql).all() as Record<string, unknown>[]

    // The photo's list is made and added, as the owner's press on "Add these" does.
    await dispatch.photo(CHAT, { sizes: [size], caption: 'todo Study' }, signal())
    expect((await t.host.call('todo.suggestionAdd', {})).ok).toBe(true)
    const before = rows('select id, title from todo_tasks order by created_at')
    expect(before.map((r) => r.title)).toEqual([
      'Sort the papers',
      'Wipe the desk',
      'Shelve the books',
    ])

    // Silas looks again, then adds one more job in that room.
    turns.push(
      { content: [use('todo.lookAtRoomPhoto', { room: 'Study' })] },
      {
        content: [
          use('todo.addMany', {
            tasks: [{ title: 'Vacuum the floor', minutes: 10 }],
            room: 'Study',
          }),
        ],
      },
      { text: 'I looked again: vacuuming the floor is missing. It waits for your OK.' },
    )
    const first = t.fakeAi.requests.length
    await dispatch.message(CHAT, 'look at the Study photo again and find more', signal())

    // The look's result: what was made and what is open, then the picture itself.
    const result = (
      t.fakeAi.requests[first + 1]?.messages.at(-1)?.content as Anthropic.ToolResultBlockParam[]
    )[0]?.content
    if (!Array.isArray(result)) throw new Error('the result has no picture')
    const json = result[0]?.type === 'text' ? (JSON.parse(result[0].text) as unknown) : null
    expect(json).toMatchObject({
      roomName: 'Study',
      made: ['Sort the papers', 'Wipe the desk', 'Shelve the books'],
      lookPhoto: expect.stringContaining('right after this result') as unknown,
    })
    expect(result[2]).toEqual({
      type: 'image',
      source: {
        type: 'base64',
        media_type: 'image/png',
        data: Buffer.from(data).toString('base64'),
      },
    })

    // Nothing was added by the turn itself: a picture is not the owner's words.
    expect(rows('select count(*) as n from todo_tasks')).toEqual([{ n: 3 }])
    const run = client.delivered
      .at(-1)
      ?.reply_markup?.inline_keyboard.flat()
      .find((k) => k.text.includes('Run'))?.callback_data
    if (run === undefined) throw new Error('no Run button')
    await dispatch.callback(
      CHAT,
      {
        update_id: 1,
        callback_query: {
          id: 'cb1',
          data: run,
          message: { message_id: 77, chat: { id: CHAT, type: 'private' } },
        },
      },
      run,
      signal(),
    )
    // The new task is beside the three that were there: none was touched, none repeated.
    const study = rows(`select id from todo_rooms where name = 'Study'`)[0]?.id
    const after = rows('select id, title, room_id from todo_tasks order by created_at')
    expect(after.slice(0, 3).map((r) => r.id)).toEqual(before.map((r) => r.id))
    expect(after.map((r) => [r.title, r.room_id])).toEqual([
      ['Sort the papers', study],
      ['Wipe the desk', study],
      ['Shelve the books', study],
      ['Vacuum the floor', study],
    ])
  })
})
