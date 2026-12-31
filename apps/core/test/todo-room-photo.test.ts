// #1099 (ADR-0057): a room's photo sent to the bot becomes a list worked out by talking with Silas.
// The photo is claimed by To-do and kept with its room; a plain follow-up message changes the
// stored list through todo_suggestionEdit and adds nothing; only a message that says to add it
// puts the tasks on the list, in that room. Core's scripted fake AI, the fake Telegram client, the
// real To-do portal, a made-up house and a synthetic picture only.
import type Anthropic from '@anthropic-ai/sdk'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import todoPlugin from '../../../plugins/todo/server/index.ts'
import type { FakeReply } from '../src/ai/fake-client.ts'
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
  summary: 'A desk with papers on it.',
  tips: ['Start with the papers on the left.'],
  tasks: [
    { title: 'Sort the papers', minutes: 10, area: null },
    { title: 'Wipe the desk', minutes: 5, area: null },
    { title: 'Shelve the books', minutes: 15, area: null },
  space: 'desk',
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
})
