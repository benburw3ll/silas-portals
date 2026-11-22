// Photos in Telegram: a tool's chat photo goes to the chat the assistant answers and Claude gets a
// note in its place, and several go as one album (#1035); a command's reply may carry a photo
// with its text as the caption (ADR-0014).
// Synthetic bytes only, behind a JPEG header; nothing reaches Telegram.
import type Anthropic from '@anthropic-ai/sdk'
import {
  CHAT_PHOTO_FIELD,
  CHAT_PHOTO_NOTES,
  CHAT_PHOTOS_FIELD,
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

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...randomBytes(48)])
const KETTLES = [
  { type: 'image/jpeg' as const, data: b64(JPEG), caption: 'Kettle A' },
  { type: 'image/png' as const, data: b64(PNG), caption: 'Kettle B' },
  { type: 'image/jpeg' as const, data: b64(JPEG), caption: 'Kettle C' },
]

/** A synthetic shop: three products with a photo each; with `mix`, the middle one isn't a photo. */
const shop = definePlugin({
  manifest: defineManifest({
    id: 'shop',
    name: 'Shop',
    version: '0.1.0',
    description: 'A test shop.',
    apiVersion: SDK_API_VERSION,
  }),
  actions: [
    implement(
      defineAction({
        name: 'shop.pick',
        description: 'Three products to choose from, with photos sent to the chat.',
        input: z.object({ mix: z.boolean().optional() }),
        // Loose on purpose: core checks each photo itself.
        output: z.object({ found: z.number(), [CHAT_PHOTOS_FIELD]: z.array(z.unknown()) }),
      }),
      ({ mix }) => ({
        found: 3,
        chatPhotos:
          mix === true ? [KETTLES[0], { type: 'image/gif', data: 'R0lG' }, KETTLES[2]] : KETTLES,
      }),
    ),
  ],
})

/** Asks for kettles over the fake Telegram client, after `prepare` sets up its failures. */
async function askShop(
  prepare: (client: FakeTelegramClient) => void = () => undefined,
  mix = false,
) {
  const t = await testApp({
    plugins: [shop],
    respond: script({ content: [use('shop_pick', { mix })] }, { text: 'Three kettles.' }),
  })
  const client = new FakeTelegramClient()
  prepare(client)
  const dispatch = new TelegramDispatch({
    client,
    assistant: t.assistant,
    log: silentLogger(),
    commands: new PluginCommands(t.host, silentLogger()),
  })
  await dispatch.message(CHAT, 'show me kettles', new AbortController().signal)
  const photos = client.calls.filter(
    (c) => c.method === 'sendPhoto' || c.method === 'sendMediaGroup',
  )
  return { t, client, photos, notes: toolResults(t.fakeAi.requests)[0]?.chatPhotos }
}

describe('several chat photos from one tool (#1035)', () => {
  it('sends them as one album, in order, each with its caption, before the answer', async () => {
    const { client, photos } = await askShop()
    expect(photos.map((c) => c.method)).toEqual(['sendMediaGroup'])
    const album = photos[0]?.method === 'sendMediaGroup' ? photos[0].body : undefined
    expect(album?.chat_id).toBe(CHAT)
    expect(album?.photos.map((p) => [p.photo.mediaType, p.caption])).toEqual([
      ['image/jpeg', 'Kettle A'],
      ['image/png', 'Kettle B'],
      ['image/jpeg', 'Kettle C'],
    ])
    expect(Buffer.from(album?.photos[1]?.photo.data ?? []).equals(Buffer.from(PNG))).toBe(true)
    expect(client.sent.at(-1)?.text).toBe('Three kettles.')
  })

  it('goes one by one when the album is refused, and never again when it may have landed', async () => {
    const refused = await askShop((c) => {
      c.fail('sendMediaGroup', 400, 'Bad Request: group refused')
    })
    expect(refused.photos.map((c) => c.method)).toEqual([
      'sendMediaGroup',
      'sendPhoto',
      'sendPhoto',
      'sendPhoto',
    ])
    const captions = refused.photos.map((c) => (c.method === 'sendPhoto' ? c.body.caption : null))
    expect(captions).toEqual([null, 'Kettle A', 'Kettle B', 'Kettle C'])
    expect(refused.notes).toEqual(Array(3).fill('sent to the chat'))

    // A gateway that gave up: Telegram may show the album, so nothing goes again.
    const unsure = await askShop((c) => {
      c.fail('sendMediaGroup', 502, 'Bad Gateway')
    })
    expect(unsure.photos.map((c) => c.method)).toEqual(['sendMediaGroup'])
    expect(unsure.notes).toEqual(Array(3).fill(CHAT_PHOTO_NOTES.unsure))
    expect(unsure.client.sent.at(-1)?.text).toBe('Three kettles.')
  })

  it('gives Claude a note per photo, in order, and never the bytes', async () => {
    const { t, photos, notes } = await askShop(undefined, true)
    const album = photos[0]?.method === 'sendMediaGroup' ? photos[0].body : undefined
    expect(album?.photos.map((p) => p.caption)).toEqual(['Kettle A', 'Kettle C'])
    expect(toolResults(t.fakeAi.requests)).toEqual([
      {
        found: 3,
        chatPhotos: [CHAT_PHOTO_NOTES.sent, CHAT_PHOTO_NOTES.invalid, CHAT_PHOTO_NOTES.sent],
      },
    ])
    expect(notes).toHaveLength(3)
    const asked = JSON.stringify(t.fakeAi.requests)
    expect(asked).not.toContain(b64(JPEG))
    expect(asked).not.toContain(b64(PNG))
  })
})
