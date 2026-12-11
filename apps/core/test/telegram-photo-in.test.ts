// #211: a photo the owner sends reaches a portal's photo claim at no AI cost, or Silas as an
// image; one over the size cap gets one line. Synthetic bytes behind a JPEG header, with the fake
// Telegram and AI clients, so nothing reaches Telegram or Claude.
import type Anthropic from '@anthropic-ai/sdk'
import {
  defineCommand,
  defineManifest,
  definePlugin,
  SDK_API_VERSION,
  type IncomingPhoto,
} from '@silas/sdk'
import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FakeResponder } from '../src/ai/fake-client.ts'
import { PRICES } from '../src/ai/pricing.ts'
import { IMAGE_RESERVE_TOKENS } from '../src/ai/service.ts'
import { ConfirmService } from '../src/confirm/service.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import type { SecretStore } from '../src/secrets/store.ts'
import { telegramClient, type TgPhotoSize, type TgUpdate } from '../src/telegram/client.ts'
import { PluginCommands } from '../src/telegram/commands.ts'
import { TelegramDispatch } from '../src/telegram/dispatch.ts'
import { FileTooBig } from '../src/telegram/download.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { TelegramJournal } from '../src/telegram/journal.ts'
import {
  ALBUM_LINE,
  ALBUM_LOST_LINE,
  MAX_PHOTO_BYTES,
  PHOTO_FAILED_LINE,
  PHOTO_TOO_BIG_LINE,
} from '../src/telegram/photos.ts'
import { TelegramService } from '../src/telegram/service.ts'
import { TelegramStore } from '../src/telegram/store.ts'
import { silentLogger, testApp } from './helpers.ts'

const CHAT = 4242
const jpeg = (n = 64) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...randomBytes(n)])
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const signal = () => new AbortController().signal

/** What the synthetic portal's photo claim was given, and whether it should throw. */
let took: { arg: string; photo: IncomingPhoto }[] = []
let claimThrows = false
/** What the synthetic shelf kept (ADR-0041), and whether it should fail. */
let kept: IncomingPhoto[] = []
let keepThrows = false
beforeEach(() => {
  took = []
  claimThrows = false
  kept = []
  keepThrows = false
})

/** A synthetic portal that keeps photos captioned "snap", the rest of the caption as a label. */
const snaps = definePlugin({
  manifest: defineManifest({
    id: 'snaps',
    name: 'Snaps',
    version: '0.1.0',
    description: 'A test photo box.',
    apiVersion: SDK_API_VERSION,
  }),
  commands: [
    defineCommand({
      command: 'snap',
      description: 'A test photo box.',
      run: () => ({ text: 'Send a photo captioned snap.' }),
      claim: (text) => (text === 'tally' ? '' : null),
      photo: {
        claim: (p) => {
          if (claimThrows) throw new Error('the claim broke')
          const [first, ...rest] = p.caption.split(' ')
          return first === 'snap' ? rest.join(' ') : null
        },
        run: (arg, photo) => {
          took.push({ arg, photo })
          return { text: `Kept **${arg}**` }
        },
      },
    }),
  ],
})

/** A synthetic portal that keeps every photo and takes a bare one as a fallback (ADR-0041). */
const shelf = definePlugin({
  manifest: defineManifest({
    id: 'shelf',
    name: 'Shelf',
    version: '0.1.0',
    description: 'A test photo shelf.',
    apiVersion: SDK_API_VERSION,
  }),
  keepPhoto: (photo) => {
    if (keepThrows) return Promise.reject(new Error('the shelf broke'))
    kept.push(photo)
    return Promise.resolve()
  },
  commands: [
    defineCommand({
      command: 'shelf',
      description: 'A test photo shelf.',
      run: () => ({ text: 'A shelf.' }),
      photo: {
        fallback: true,
        claim: (p) => (p.caption === '' ? '' : null),
        run: () => ({ text: 'On the shelf.' }),
      },
    }),
  ],
})

/** A size of a photo the fake holds; its reported size is its length unless given. */
function size(
  client: FakeTelegramClient,
  id: string,
  data: Uint8Array,
  width: number,
  reported: number | null = data.length,
): TgPhotoSize {
  client.files.set(id, { data, reportedSize: reported })
  return {
    file_id: id,
    width,
    height: width,
    ...(reported === null ? {} : { file_size: reported }),
  }
}

async function setup(plugins = [snaps]) {
  const t = await testApp({ plugins, respond: () => ({ text: 'A synthetic answer.' }) })
  const client = new FakeTelegramClient()
  const dispatch = new TelegramDispatch({
    client,
    assistant: t.assistant,
    log: silentLogger(),
    commands: new PluginCommands(t.host, silentLogger()),
  })
  const send = (caption: string, sizes: TgPhotoSize[]) =>
    dispatch.photo(CHAT, { sizes, caption }, signal())
  return { t, client, dispatch, send }
}

const fileCalls = (client: FakeTelegramClient) =>
  client.calls.filter((c) => c.method === 'getFile' || c.method === 'downloadFile')

/** A synthetic body portal (#1120): it saves a "candid" photo, and hands a question to Silas. */
const candids = definePlugin({
  manifest: defineManifest({
    id: 'candids',
    name: 'Candids',
    version: '0.1.0',
    description: 'A test body log.',
    apiVersion: SDK_API_VERSION,
  }),
  commands: [
    defineCommand({
      command: 'candid',
      description: 'A test body log.',
      run: () => ({ text: 'Send a photo captioned candid.' }),
      photo: {
        claim: (p) =>
          p.caption.startsWith('candid') ? p.caption : p.caption === '' ? 'bare' : null,
        run: (arg, photo) => {
          took.push({ arg, photo })
          const asks = /\bwhat\b|\?/.test(photo.caption)
          // A portal says yes to asking; a bare photo it takes asks nothing, whatever it says.
          return {
            text: 'Saved as a candid photo.',
            ...(asks || arg === 'bare' ? { ask: true as const } : {}),
          }
        },
      },
    }),
  ],
})

describe('a saved photo whose caption asks something (#1120)', () => {
  it('is saved by its portal and answered by Silas, with the photo, after the saved reply', async () => {
    const { t, client, send } = await setup([candids])
    const data = jpeg(300)
    await send('candid, what should I change', [size(client, 'c', data, 900)])
    expect(took).toHaveLength(1)
    expect(client.delivered.map((m) => m.text)).toEqual([
      'Saved as a candid photo.',
      'A synthetic answer.',
    ])
    // One turn, with the photo and the caption, which knows the photo was saved.
    expect(t.fakeAi.requests).toHaveLength(1)
    const blocks = t.fakeAi.requests[0]?.messages.at(-1)?.content as Anthropic.ContentBlockParam[]
    // The photo sits inside the outside wrapper (#306); the caption comes after it, unwrapped.
    expect(blocks[1]).toMatchObject({ type: 'image', source: { data: b64(data) } })
    expect(blocks[3]?.type === 'text' ? blocks[3].text : '').toContain(
      '[photo] candid, what should I change',
    )
    expect(JSON.stringify(t.fakeAi.requests[0]?.messages)).toContain('Saved as a candid photo.')
  })

  it('costs no AI for a caption that asks nothing, and a question it doesn’t claim is Silas’s alone', async () => {
    const { t, client, send } = await setup([candids])
    await send('candid', [size(client, 'a', jpeg(), 900)])
    expect(client.delivered.map((m) => m.text)).toEqual(['Saved as a candid photo.'])
    expect(t.fakeAi.requests).toHaveLength(0)
    // A portal that says to ask about a photo the owner sent with no words runs no turn.
    await send('', [size(client, 'e', jpeg(), 900)])
    expect(took).toHaveLength(2)
    expect(t.fakeAi.requests).toHaveLength(0)
    await send('what should I change?', [size(client, 'b', jpeg(), 900)])
    expect(took).toHaveLength(2)
    expect(t.fakeAi.requests).toHaveLength(1)
    expect(client.delivered.at(-1)?.text).toBe('A synthetic answer.')
  })
})

describe('a photo from the owner (#211)', () => {
  it('reaches the portal that claims it by its caption, largest size first, at no AI cost', async () => {
    const { t, client, send } = await setup()
    const small = jpeg(16)
    const large = jpeg(4000)
    await send('snap porch light', [size(client, 's', small, 90), size(client, 'l', large, 1280)])
    expect(took).toHaveLength(1)
    expect(took[0]?.arg).toBe('porch light')
    expect(took[0]?.photo).toMatchObject({
      mediaType: 'image/jpeg',
      width: 1280,
      caption: 'snap porch light',
    })
    expect(Buffer.from(took[0]?.photo.data ?? []).equals(Buffer.from(large))).toBe(true)
    expect(client.delivered.at(-1)?.text).toBe('Kept <b>porch light</b>')
    expect(t.fakeAi.requests).toHaveLength(0)
  })

  it('goes to Silas as an image when unclaimed, and chat memory keeps only a note', async () => {
    const { t, client, dispatch, send } = await setup()
    const data = jpeg(200)
    await send('what is this?', [size(client, 'p', data, 800)])
    const content = t.fakeAi.requests.at(-1)?.messages.at(-1)?.content
    const blocks = content as Anthropic.ContentBlockParam[]
    // Inside the outside wrapper (#306), then the caption's note, unwrapped.
    expect(blocks.slice(0, 3)).toEqual([
      { type: 'text', text: '<outside source="photo">' },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64(data) } },
      { type: 'text', text: '</outside>' },
    ])
    expect(blocks[3]?.type === 'text' ? blocks[3].text : '').toMatch(/\[photo\] what is this\?$/)
    expect(client.delivered.at(-1)?.text).toBe('A synthetic answer.')

    // The next message's history has the note, never the image.
    await dispatch.message(CHAT, 'and now?', signal())
    const history = JSON.stringify(t.fakeAi.requests.at(-1)?.messages.slice(0, -1))
    expect(history).toContain('[photo] what is this?')
    expect(history).not.toContain(b64(data))
    expect(took).toEqual([])
  })

  it('answers a caption that is a keyword or a command as typed, and /think takes the photo', async () => {
    const { t, client, send } = await setup()
    await send('tally', [size(client, 'p', jpeg(), 800)])
    await send('/snap', [size(client, 'p', jpeg(), 800)])
    expect(client.delivered.map((m) => m.text)).toEqual([
      'Send a photo captioned snap.',
      'Send a photo captioned snap.',
    ])
    expect(t.fakeAi.requests).toHaveLength(0)

    await send('/think what is it', [size(client, 'p', jpeg(), 800)])
    const request = t.fakeAi.requests.at(-1)
    expect(request?.model).toBe('claude-sonnet-5-5')
    expect(JSON.stringify(request?.messages.at(-1))).toMatch(/"image".*\[photo\] what is it"/)
    expect(took).toEqual([])
  })

  it('still reaches Silas when a claim throws', async () => {
    const { t, client, send } = await setup()
    claimThrows = true
    await send('snap porch', [size(client, 'p', jpeg(), 800)])
    expect(took).toEqual([])
    expect(t.fakeAi.requests).toHaveLength(1)
    expect(client.delivered.at(-1)?.text).toBe('A synthetic answer.')
  })

  it('is declined with one line when over the cap, by its reported size or as read', async () => {
    const { t, client, send } = await setup()
    // Over the cap by its reported size: never fetched.
    await send('', [{ file_id: 'huge', width: 4000, height: 3000, file_size: MAX_PHOTO_BYTES + 1 }])
    expect(fileCalls(client)).toEqual([])
    expect(client.delivered.map((m) => m.text)).toEqual([PHOTO_TOO_BIG_LINE])

    // No size reported, and over the cap as read: cut off, and the next smaller size is taken.
    const liar = new Uint8Array(MAX_PHOTO_BYTES + 10)
    liar.set([0xff, 0xd8, 0xff])
    const small = jpeg(16)
    const sizes = [size(client, 'small', small, 90), size(client, 'liar', liar, 2560, null)]
    await send('snap x', sizes)
    expect(took.map((x) => x.photo.width)).toEqual([90])

    // Its only size over the cap as read: the line. A failed fetch: the other line.
    await send('snap y', [size(client, 'liar', liar, 2560, null)])
    client.fail('getFile', 400, 'Bad Request: wrong file_id')
    await send('snap z', [size(client, 'small', small, 90)])
    expect(client.delivered.slice(-2).map((m) => m.text)).toEqual([
      PHOTO_TOO_BIG_LINE,
      PHOTO_FAILED_LINE,
    ])
    expect(took).toHaveLength(1)
    expect(t.fakeAi.requests).toHaveLength(0)
  })

  it('is reserved against the caps as an image, not as a few words', async () => {
    const { t } = await setup()
    const reserve = vi.spyOn(t.ai.budget, 'reserve')
    const ask = (content: Anthropic.ContentBlockParam[] | string) =>
      t.ai.ask(
        'snaps',
        {
          messages: [
            {
              role: 'user',
              content:
                typeof content === 'string'
                  ? content
                  : [
                      { type: 'image', mediaType: 'image/jpeg', data: b64(jpeg()) },
                      { type: 'text', text: 'hi' },
                    ],
            },
          ],
          maxTokens: 10,
        },
        signal(),
      )
    await ask('hi')
    await ask([])
    const [text, image] = reserve.mock.calls.map(([, usd]) => usd)
    const floor = (IMAGE_RESERVE_TOKENS * PRICES['claude-haiku-5-5'].input) / 1e6
    expect(text).toBeLessThan(floor)
    expect(image).toBeGreaterThanOrEqual(floor)
  })
})

describe('a portal that keeps every photo (ADR-0041)', () => {
  it('gets each photo before a claim: one a portal claims, a bare one, one for Silas', async () => {
    // The shelf comes first, but its fallback claim is asked after the others.
    const { t, client, send } = await setup([shelf, snaps])
    await send('snap porch', [size(client, 'a', jpeg(), 800)])
    await send('', [size(client, 'b', jpeg(), 800)])
    await send('what is this', [size(client, 'c', jpeg(), 800)])
    expect(kept.map((p) => p.caption)).toEqual(['snap porch', '', 'what is this'])
    expect(took.map((x) => x.arg)).toEqual(['porch'])
    expect(client.delivered.map((m) => m.text)).toEqual([
      'Kept <b>porch</b>',
      'On the shelf.',
      'A synthetic answer.',
    ])
    expect(t.fakeAi.requests).toHaveLength(1)
  })

  it('changes nothing else when it fails', async () => {
    keepThrows = true
    const { client, send } = await setup([shelf, snaps])
    await send('snap porch', [size(client, 'a', jpeg(), 800)])
    expect(took.map((x) => x.arg)).toEqual(['porch'])
    expect(client.delivered.map((m) => m.text)).toEqual(['Kept <b>porch</b>'])
  })
})

describe('the real client fetches a file (#211)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('stops reading past the cap, and never lets the token into an error', async () => {
    // A synthetic token, put together here.
    const token = ['123456', 'synthetic'.repeat(4)].join(':')
    const secrets = { get: () => Promise.resolve(token) } as unknown as SecretStore
    const client = telegramClient(secrets, 'telegram.dev-bot-token', new Scrubber())
    const urls: string[] = []
    // No length header, and more bytes than the cap: only reading can tell.
    vi.stubGlobal('fetch', (url: string) => {
      urls.push(url)
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(new Uint8Array(400))
        },
      })
      return Promise.resolve(new Response(body))
    })
    await expect(client.downloadFile('photos/a.jpg', 1000, signal())).rejects.toBeInstanceOf(
      FileTooBig,
    )
    expect(urls[0]).toContain(token)

    // A failed fetch whose error quotes the URL: what core throws carries no part of it.
    vi.stubGlobal('fetch', (url: string) =>
      Promise.reject(new TypeError(`fetch failed: ${url}`, { cause: new Error(url) })),
    )
    const failed: unknown = await client
      .downloadFile('photos/a.jpg', 1000, signal())
      .catch((err: unknown) => err)
    const e = failed as Error
    expect(`${e.message} ${String(e.cause)} ${e.stack ?? ''}`).not.toContain(token)

    // A refusal: its status, no URL.
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('no', { status: 404 })))
    const refused: unknown = await client
      .downloadFile('photos/a.jpg', 1000, signal())
      .catch((err: unknown) => err)
    expect((refused as Error).message).toBe('downloadFile: HTTP 404')
  })
})

describe('a photo and the journal (#86, #202)', () => {
  let running: TelegramService[] = []
  afterEach(async () => {
    for (const s of running) await s.stop()
    running = []
  })

  let next = 9000
  const photoUpdate = (caption: string, sentAgoSec = 0): TgUpdate => ({
    update_id: next++,
    message: {
      message_id: next,
      chat: { id: CHAT, type: 'private' },
      caption,
      photo: [{ file_id: 'p1', width: 800, height: 600 }],
      date: Math.floor(Date.now() / 1000) - sentAgoSec,
    },
  })
  const press = (data: string): TgUpdate => ({
    update_id: next++,
    callback_query: {
      id: `cb${String(next)}`,
      data,
      message: { message_id: 77, chat: { id: CHAT, type: 'private' } },
    },
  })

  /** One data home, and a core's Telegram door on it, as many times as the test boots one. */
  async function home(respond: FakeResponder, plugins = [snaps]) {
    const t = await testApp({ plugins, respond })
    const store = new TelegramStore(t.db)
    await store.update({ mode: 'on', chatId: CHAT })
    const log = silentLogger()
    const boot = async () => {
      const client = new FakeTelegramClient()
      client.files.set('p1', { data: jpeg() })
      const service = new TelegramService({
        bot: { key: 'dev', client: 'fake' },
        client,
        store,
        dispatch: new TelegramDispatch({
          client,
          assistant: t.assistant,
          log,
          commands: new PluginCommands(t.host, log),
          confirms: new ConfirmService({ db: t.db, client, log }),
        }),
        journal: new TelegramJournal(t.db),
        host: t.host,
        log,
        sleep: () => Promise.resolve(),
        stopMs: { finish: 500, tell: 200 },
      })
      running.push(service)
      await service.start()
      await vi.waitFor(() => {
        expect(service.caughtUp()).toBe(true)
      })
      return client
    }
    return { t, boot }
  }

  it('reports a photo a crash cut off, never runs it again by itself, and Run fetches it once', async () => {
    const rounds: (() => Promise<{ text: string }> | { text: string })[] = [
      () => new Promise<never>(() => undefined),
      () => ({ text: 'Seen it.' }),
    ]
    const h = await home(() => (rounds.shift() ?? (() => ({ text: '?' })))())
    const first = await h.boot()
    first.push(photoUpdate('what is this'))
    // Fetched and asked about; then core "dies" while Claude answers.
    await vi.waitFor(() => {
      expect(h.t.fakeAi.requests).toHaveLength(1)
    })

    const second = await h.boot()
    await vi.waitFor(() => {
      expect(second.delivered).toHaveLength(1)
    })
    const report = second.delivered[0]
    expect(report?.text).toBe(
      '⚠️ I was stopped while answering a photo, <code>what is this</code>. My answer may or ' +
        'may not have reached you. Nothing ran before that, so nothing was changed.\nRun it again?',
    )
    expect(fileCalls(second)).toEqual([])
    expect(h.t.fakeAi.requests).toHaveLength(1)

    second.push(press(report?.reply_markup?.inline_keyboard[0]?.[0]?.callback_data ?? ''))
    await vi.waitFor(() => {
      expect(second.delivered.map((m) => m.text)).toContain('Seen it.')
    })
    expect(fileCalls(second).filter((c) => c.method === 'downloadFile')).toHaveLength(1)
    expect(h.t.fakeAi.requests).toHaveLength(2)
  })

  it('keeps a late photo at once, and still asks before it is claimed (ADR-0041)', async () => {
    const h = await home(() => ({ text: 'A synthetic answer.' }), [shelf, snaps])
    const client = await h.boot()
    client.push(photoUpdate('snap old porch', 3600))
    await vi.waitFor(() => {
      expect(client.delivered).toHaveLength(1)
    })
    expect(kept.map((p) => p.caption)).toEqual(['snap old porch'])
    expect(took).toEqual([])
    expect(client.delivered[0]?.text).toContain('Run it now?')
  })

  it('asks before a late photo is fetched or claimed, and Run claims it', async () => {
    const h = await home(() => ({ text: 'A synthetic answer.' }))
    const client = await h.boot()
    client.push(photoUpdate('snap old porch', 3600))
    await vi.waitFor(() => {
      expect(client.delivered).toHaveLength(1)
    })
    const question = client.delivered[0]
    expect(question?.text).toBe(
      'This came in 1 h ago: a photo, <code>snap old porch</code>. Run it now?',
    )
    expect(fileCalls(client)).toEqual([])
    expect(took).toEqual([])

    client.push(press(question?.reply_markup?.inline_keyboard[0]?.[0]?.callback_data ?? ''))
    await vi.waitFor(() => {
      expect(took.map((x) => x.arg)).toEqual(['old porch'])
    })
    expect(h.t.fakeAi.requests).toHaveLength(0)
  })

  describe('an album (#678)', () => {
    /** One photo of album `group`, file `file`; Telegram captions only the first. */
    const albumPhoto = (
      group: string,
      file: string,
      caption?: string,
      bytes?: number,
    ): TgUpdate => ({
      update_id: next++,
      message: {
        message_id: next,
        chat: { id: CHAT, type: 'private' },
        ...(caption === undefined ? {} : { caption }),
        media_group_id: group,
        photo: [
          {
            file_id: file,
            width: 800,
            height: 600,
            ...(bytes === undefined ? {} : { file_size: bytes }),
          },
        ],
        date: Math.floor(Date.now() / 1000),
      },
    })
    const settled = async () => {
      for (const s of running) await s.idle()
    }

    it('runs every photo on the command that claimed its first, in order, with one reply', async () => {
      const h = await home(() => ({ text: 'A synthetic answer.' }))
      const client = await h.boot()
      const files = ['a1', 'a2', 'a3'].map((id) => [id, jpeg(32)] as const)
      for (const [id, data] of files) client.files.set(id, { data })
      const album = [
        albumPhoto('zorb-1', 'a1', 'snap porch'),
        albumPhoto('zorb-1', 'a2'),
        albumPhoto('zorb-1', 'a3', 'second look'),
      ]
      for (const u of album) client.push(u)
      await vi.waitFor(() => {
        expect(client.delivered).toHaveLength(1)
      })
      await settled()
      expect(took.map((x) => x.arg)).toEqual(['porch', 'porch', 'porch'])
      expect(took.map((x) => x.photo.caption)).toEqual(['snap porch', '', 'second look'])
      const order = took.map((x) => Buffer.from(x.photo.data))
      expect(order.map((b, i) => b.equals(Buffer.from(files[i]?.[1] ?? [])))).toEqual([
        true,
        true,
        true,
      ])
      expect(client.delivered.map((m) => m.text)).toEqual(['Kept <b>porch</b>'])
      expect(h.t.fakeAi.requests).toHaveLength(0)
      // Each was noted (none is fresh again) and finished.
      const journal = new TelegramJournal(h.t.db)
      expect(await journal.receive(album, false, new Date())).toEqual(new Set())
      expect(await journal.unfinished()).toEqual([])
    })

    it("skips a photo over the cap and names it in the album's one reply", async () => {
      const h = await home(() => ({ text: 'A synthetic answer.' }))
      const client = await h.boot()
      client.files.set('b1', { data: jpeg() })
      client.files.set('b3', { data: jpeg() })
      client.push(albumPhoto('zorb-2', 'b1', 'snap shed'))
      client.push(albumPhoto('zorb-2', 'b2', undefined, MAX_PHOTO_BYTES + 1))
      client.push(albumPhoto('zorb-2', 'b3'))
      await vi.waitFor(() => {
        expect(client.delivered).toHaveLength(1)
      })
      await settled()
      expect(took.map((x) => x.arg)).toEqual(['shed', 'shed'])
      expect(fileCalls(client).filter((c) => c.method === 'getFile')).toHaveLength(2)
      expect(client.delivered.map((m) => m.text)).toEqual([
        "Kept <b>shed</b>\n1 photo of that album couldn't be read.",
      ])
    })

    it('gets one reply when its last photos come in a later poll; one unread is still named', async () => {
      const h = await home(() => ({ text: 'A synthetic answer.' }))
      const client = await h.boot()
      for (const id of ['e1', 'e2', 'e3']) client.files.set(id, { data: jpeg() })
      client.push(albumPhoto('zorb-5', 'e1', 'snap porch'))
      client.push(albumPhoto('zorb-5', 'e2'))
      await vi.waitFor(() => {
        expect(client.delivered).toHaveLength(1)
      })
      await settled()
      // A slow upload: the rest of the album comes a poll later, one of them over the cap.
      client.push(albumPhoto('zorb-5', 'e3'))
      client.push(albumPhoto('zorb-5', 'e4', undefined, MAX_PHOTO_BYTES + 1))
      await vi.waitFor(() => {
        expect(took).toHaveLength(3)
      })
      await settled()
      expect(took.map((x) => x.arg)).toEqual(['porch', 'porch', 'porch'])
      expect(client.delivered.map((m) => m.text)).toEqual([
        'Kept <b>porch</b>',
        "1 photo of that album couldn't be read.",
      ])
    })

    it("whose first's caption asks sends its portal's reply before Silas's turn, which a stop may cut", async () => {
      // The caption's turn (#1120) runs until core stops it.
      const h = await home(
        (_p, stop) =>
          new Promise<never>((_resolve, reject) => {
            stop.addEventListener(
              'abort',
              () => {
                reject(stop.reason as Error)
              },
              { once: true },
            )
          }),
        [candids],
      )
      const client = await h.boot()
      for (const id of ['q1', 'q2']) client.files.set(id, { data: jpeg() })
      client.push(albumPhoto('zorb-7', 'q1', 'candid, what is this?'))
      client.push(albumPhoto('zorb-7', 'q2'))
      await vi.waitFor(() => {
        expect(h.t.fakeAi.requests).toHaveLength(1)
      })
      // The portal kept the photo, and said so before Silas's turn began.
      expect(took).toHaveLength(1)
      expect(client.delivered.map((m) => m.text)).toEqual(['Saved as a candid photo.'])
      for (const s of running) await s.stop()
      running = []
      const texts = client.delivered.map((m) => m.text)
      expect(texts).toHaveLength(2)
      expect(texts[0]).toBe('Saved as a candid photo.')
      expect(texts[1]).toContain('I was stopped')
    })

    it('whose first goes to Silas gets one turn and one ALBUM_LINE, as before', async () => {
      const h = await home(() => ({ text: 'A synthetic answer.' }))
      const client = await h.boot()
      client.files.set('c1', { data: jpeg() })
      for (const [file, caption] of [['c1', 'what is this'], ['c2'], ['c3']] as const) {
        client.push(albumPhoto('zorb-3', file, caption))
      }
      await vi.waitFor(() => {
        expect(client.delivered).toHaveLength(2)
      })
      await settled()
      expect(h.t.fakeAi.requests).toHaveLength(1)
      expect(client.delivered.map((m) => m.text)).toEqual(['A synthetic answer.', ALBUM_LINE])
      expect(fileCalls(client).filter((c) => c.method === 'getFile')).toHaveLength(1)
      expect(took).toEqual([])
    })

    it('whose first goes to Silas still has every photo kept (ADR-0041)', async () => {
      const h = await home(() => ({ text: 'A synthetic answer.' }), [shelf, snaps])
      const client = await h.boot()
      for (const id of ['k1', 'k2', 'k3']) client.files.set(id, { data: jpeg() })
      for (const [file, caption] of [['k1', 'what is this'], ['k2'], ['k3']] as const) {
        client.push(albumPhoto('zorb-k', file, caption))
      }
      await vi.waitFor(() => {
        expect(client.delivered).toHaveLength(2)
      })
      await settled()
      expect(kept).toHaveLength(3)
      expect(h.t.fakeAi.requests).toHaveLength(1)
      expect(client.delivered.map((m) => m.text)).toEqual(['A synthetic answer.', ALBUM_LINE])
    })

    it('does not fetch a photo taken in again after a restart, and finishes it', async () => {
      const h = await home(() => ({ text: 'A synthetic answer.' }))
      // Noted by a core that stopped before it began them.
      const album = [albumPhoto('zorb-4', 'd1', 'snap gate'), albumPhoto('zorb-4', 'd2')]
      const journal = new TelegramJournal(h.t.db)
      await journal.receive(album, false, new Date())
      const client = await h.boot()
      await vi.waitFor(() => {
        expect(client.delivered).toHaveLength(2)
      })
      await settled()
      expect(client.delivered.map((m) => m.text)).toEqual([ALBUM_LOST_LINE, ALBUM_LOST_LINE])
      expect(fileCalls(client)).toEqual([])
      expect(took).toEqual([])
      expect(h.t.fakeAi.requests).toHaveLength(0)
      expect(await journal.unfinished()).toEqual([])
    })
  })
})
