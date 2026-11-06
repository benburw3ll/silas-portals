// Photos in Telegram: a tool's chat photo goes to the chat the assistant answers and Claude gets a
// note in its place; a command's reply may carry a photo with its text as the caption (ADR-0014).
// Synthetic bytes only, behind a JPEG header; nothing reaches Telegram.
import type Anthropic from '@anthropic-ai/sdk'
import {
  CHAT_PHOTO_FIELD,
  ChatPhoto,
  defineAction,
  defineCommand,
  defineManifest,
  definePlugin,
  implement,
  SDK_API_VERSION,
} from '@silas/sdk'
import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { FakeReply } from '../src/ai/fake-client.ts'
import { PluginCommands } from '../src/telegram/commands.ts'
import { TelegramDispatch } from '../src/telegram/dispatch.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { CAPTION_CHARS } from '../src/telegram/format.ts'
import { silentLogger, testApp } from './helpers.ts'

const CHAT = 4242
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...randomBytes(64)])
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')

/** A synthetic camera: a snapshot tool with a chat photo, and a /cam command with a photo reply. */
const camera = definePlugin({
  manifest: defineManifest({
    id: 'cam',
    name: 'Camera',
    version: '0.1.0',
    description: 'A test camera.',
    apiVersion: SDK_API_VERSION,
  }),
  actions: [
    implement(
      defineAction({
        name: 'cam.snapshot',
        description: 'A snapshot, sent to the chat.',
        input: z.object({}),
        output: z.object({
          camera: z.string(),
          takenAt: z.string(),
          [CHAT_PHOTO_FIELD]: ChatPhoto,
        }),
      }),
      () => ({
        camera: 'Porch',
        takenAt: '2026-03-10T15:00:00Z',
        chatPhoto: { type: 'image/jpeg' as const, data: b64(JPEG), caption: 'Porch <3 & co' },
      }),
    ),
  ],
  commands: [
    defineCommand({
      command: 'cam',
      description: 'A snapshot.',
      run: (arg) => ({
        text: arg === 'long' ? `**Porch** ${'x'.repeat(CAPTION_CHARS)}` : '**Porch** at 3:00',
        buttons: [[{ text: 'Again', command: '/cam' }]],
        photo: { mediaType: 'image/jpeg', data: JPEG },
      }),
    }),
  ],
})

let ids = 0
const use = (name: string, input: unknown = {}): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name,
  input,
  caller: { type: 'direct' },
})

const script =
  (...replies: FakeReply[]) =>
  () =>
    replies.shift() ?? { text: 'Done.' }

/** The tool results in the last request's last message, as Claude got them. */
const toolResults = (requests: Anthropic.MessageCreateParamsNonStreaming[]) =>
  ((requests.at(-1)?.messages.at(-1)?.content ?? []) as Anthropic.ToolResultBlockParam[]).map(
    (r) => JSON.parse(r.content as string) as Record<string, unknown>,
  )

async function setup() {
  const t = await testApp({
    plugins: [camera],
    respond: script({ content: [use('cam_snapshot')] }, { text: 'Here is the porch.' }),
  })
  const client = new FakeTelegramClient()
  const dispatch = new TelegramDispatch({
    client,
    assistant: t.assistant,
    log: silentLogger(),
    commands: new PluginCommands(t.host, silentLogger()),
  })
  const say = (text: string) => dispatch.message(CHAT, text, new AbortController().signal)
  return { t, client, say }
}

describe('chat photos from tools', () => {
  it('sends the photo to the chat, then the answer, and Claude sees a note instead of the bytes', async () => {
    const { t, client, say } = await setup()
    await say('show me the porch')
    const sent = client.calls.filter((c) => c.method === 'sendPhoto' || c.method === 'sendMessage')
    expect(sent.map((c) => c.method)).toEqual(['sendPhoto', 'sendMessage'])
    const photo = sent[0]?.method === 'sendPhoto' ? sent[0].body : undefined
    expect(photo).toMatchObject({ chat_id: CHAT, caption: 'Porch &lt;3 &amp; co' })
    expect(photo?.photo.mediaType).toBe('image/jpeg')
    expect(Buffer.from(photo?.photo.data ?? []).equals(Buffer.from(JPEG))).toBe(true)
    expect(client.sent.at(-1)?.text).toBe('Here is the porch.')

    expect(toolResults(t.fakeAi.requests)).toEqual([
      { camera: 'Porch', takenAt: '2026-03-10T15:00:00Z', chatPhoto: 'sent to the chat' },
    ])
    expect(JSON.stringify(t.fakeAi.requests)).not.toContain(b64(JPEG))
  })

  it('never retries on the larger model once a photo went to the chat (#139)', async () => {
    const t = await testApp({
      plugins: [camera],
      respond: script({ content: [use('cam_snapshot')] }, { text: 'The por', stop: 'max_tokens' }),
    })
    let photos = 0
    const result = await t.assistant.ask('telegram', '7', 'porch?', new AbortController().signal, {
      sendPhoto: () => {
        photos++
        return Promise.resolve()
      },
    })
    expect(result).toMatchObject({ stop: 'cut-short', model: 'claude-haiku-5-5' })
    expect(photos).toBe(1)
    expect(t.fakeAi.requests).toHaveLength(2)
  })

  it('tells Claude when there is no chat (the hub’s "Try it")', async () => {
    const { t } = await setup()
    const result = await t.assistant.ask('hub', 'hub', 'porch?', new AbortController().signal)
    expect(result.text).toBe('Here is the porch.')
    expect(toolResults(t.fakeAi.requests)).toEqual([
      { camera: 'Porch', takenAt: '2026-03-10T15:00:00Z', chatPhoto: 'not sent: no chat' },
    ])
    expect(t.fakeTelegram.calls).toEqual([])
  })
})

describe('photos in command replies', () => {
  it('sends one photo with the text as caption and the buttons under it, without AI', async () => {
    const { t, client, say } = await setup()
    await say('/cam')
    expect(client.calls.map((c) => c.method)).toEqual(['sendPhoto'])
    const call = client.calls[0]
    const body = call?.method === 'sendPhoto' ? call.body : undefined
    expect(body).toMatchObject({
      chat_id: CHAT,
      caption: '<b>Porch</b> at 3:00',
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [[{ text: 'Again', callback_data: 'wb:/cam' }]] },
    })
    expect(t.fakeAi.requests).toEqual([])
  })

  it('sends the photo, then the text with the buttons, when the text is over the caption limit', async () => {
    const { client, say } = await setup()
    await say('/cam long')
    expect(client.calls.map((c) => c.method)).toEqual(['sendPhoto', 'sendMessage'])
    const first = client.calls[0]
    expect(first?.method === 'sendPhoto' ? first.body : undefined).toMatchObject({ caption: '' })
    expect(first?.method === 'sendPhoto' ? first.body.reply_markup : 'none').toBeUndefined()
    expect(client.sent[0]?.text).toMatch(/^<b>Porch<\/b> x+$/)
    expect(client.sent[0]?.reply_markup).toEqual({
      inline_keyboard: [[{ text: 'Again', callback_data: 'wb:/cam' }]],
    })
  })
})
