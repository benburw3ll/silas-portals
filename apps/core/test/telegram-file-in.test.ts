// ADR-0078: a video or file the owner sends reaches the portal that keeps files, fetched under the
// cap, at no AI cost, and its line is the reply; one over the cap gets one line and nothing kept.
// With no such portal, nothing is fetched. Synthetic bytes, the fake Telegram and AI clients.
import { defineManifest, definePlugin, SDK_API_VERSION, type IncomingFile } from '@silas/sdk'
import { randomBytes } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { TgMessage } from '../src/telegram/client.ts'
import { PluginCommands } from '../src/telegram/commands.ts'
import { TelegramDispatch } from '../src/telegram/dispatch.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import {
  FILE_TOO_BIG_LINE,
  MAX_FILE_BYTES,
  safeFileName,
  sentFileOf,
} from '../src/telegram/files.ts'
import { silentLogger, testApp } from './helpers.ts'

const CHAT = 4242
const signal = () => new AbortController().signal

let kept: IncomingFile[] = []
beforeEach(() => {
  kept = []
})

/** A synthetic portal that keeps every file (the real one is on FILE_KEEPERS; this is a test). */
const box = definePlugin({
  manifest: defineManifest({
    id: 'box',
    name: 'Box',
    version: '0.1.0',
    description: 'A test file box.',
    apiVersion: SDK_API_VERSION,
  }),
  keepFile: (file) => {
    kept.push(file)
    return Promise.resolve('Saved to Box.')
  },
})

const message = (fields: Record<string, unknown>) =>
  TgMessage.parse({ message_id: 1, chat: { id: CHAT, type: 'private' }, ...fields })

async function setup(plugins = [box]) {
  const t = await testApp({ plugins, respond: () => ({ text: 'A synthetic answer.' }) })
  const client = new FakeTelegramClient()
  const dispatch = new TelegramDispatch({
    client,
    assistant: t.assistant,
    log: silentLogger(),
    commands: new PluginCommands(t.host, silentLogger()),
  })
  return { t, client, dispatch }
}

describe('a video or file from the owner (ADR-0078)', () => {
  it('is fetched and kept by the portal that keeps files, its name made safe, at no AI cost', async () => {
    const { t, client, dispatch } = await setup()
    const data = new Uint8Array(randomBytes(300))
    client.files.set('doc1', { data, reportedSize: data.length })
    const sent = sentFileOf(
      message({
        caption: '  the example form ',
        document: {
          file_id: 'doc1',
          file_size: data.length,
          file_name: '..\\..\\Example<form>.pdf',
          mime_type: 'application/pdf',
        },
      }),
    )
    expect(sent?.kind).toBe('file')
    expect(dispatch.keepsFiles()).toBe(true)
    if (sent === undefined) throw new Error('not a file')
    await dispatch.file(CHAT, sent, signal())
    expect(kept).toHaveLength(1)
    expect(kept[0]).toMatchObject({
      kind: 'file',
      name: 'Exampleform.pdf',
      mediaType: 'application/pdf',
      caption: 'the example form',
    })
    expect(Buffer.from(kept[0]?.data ?? []).equals(Buffer.from(data))).toBe(true)
    expect(client.delivered.at(-1)?.text).toBe('Saved to Box.')
    expect(t.fakeAi.requests).toHaveLength(0)
  })

  it('reads a video as a video and leaves a GIF alone; one over the cap is refused unfetched', async () => {
    const { client, dispatch } = await setup()
    const video = sentFileOf(
      message({ video: { file_id: 'v1', width: 720, height: 1280, duration: 12.4 } }),
    )
    expect(video?.kind).toBe('video')
    expect(sentFileOf(message({ animation: {}, document: { file_id: 'g1' } }))).toBeUndefined()
    const big = sentFileOf(message({ video: { file_id: 'v2', file_size: MAX_FILE_BYTES + 1 } }))
    if (big === undefined) throw new Error('not a video')
    await dispatch.file(CHAT, big, signal())
    expect(kept).toEqual([])
    expect(client.calls.filter((c) => c.method === 'getFile')).toEqual([])
    expect(client.delivered.at(-1)?.text).toBe(FILE_TOO_BIG_LINE)
  })

  it('is not fetched when no portal keeps files', async () => {
    const { dispatch } = await setup([])
    expect(dispatch.keepsFiles()).toBe(false)
  })

  it('makes a name safe: no path, no reserved characters, no leading dots', () => {
    expect(safeFileName('D:\\docs\\notes.txt')).toBe('notes.txt')
    expect(safeFileName('../a/b/..hidden')).toBe('hidden')
    expect(safeFileName('a\u0000b|c?.zip')).toBe('abc.zip')
    expect(safeFileName('invoice\u202efdp.exe')).toBe('invoicefdp.exe')
    expect(safeFileName(undefined)).toBe('')
  })
})
