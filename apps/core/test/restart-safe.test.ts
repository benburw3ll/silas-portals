// #202: a restart loses no Telegram message and runs none twice. One home with a synthetic
// lights portal, the fake AI and Telegram clients, and cores the test starts, stops or leaves
// for dead (a crash: it never touches the journal again).
import type Anthropic from '@anthropic-ai/sdk'
import { defineAction, defineManifest, definePlugin, implement } from '@silas/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { FakeResponder } from '../src/ai/fake-client.ts'
import { ConfirmService } from '../src/confirm/service.ts'
import { telegramUpdates } from '../src/db/schema/core.ts'
import type { SendMessage, TgUpdate } from '../src/telegram/client.ts'
import { PluginCommands } from '../src/telegram/commands.ts'
import { TelegramDispatch } from '../src/telegram/dispatch.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { TelegramJournal } from '../src/telegram/journal.ts'
import { TelegramService } from '../src/telegram/service.ts'
import { TelegramStore } from '../src/telegram/store.ts'
import { silentLogger, testApp } from './helpers.ts'

const CHAT = 4242

let switched: unknown[] = []
const lights = definePlugin({
  manifest: defineManifest({
    id: 'lights',
    name: 'Lights',
    version: '0.1.0',
    description: 'Room lights.',
    apiVersion: 1,
  }),
  actions: [
    implement(
      defineAction({
        name: 'lights.set',
        label: 'Switch a room',
        description: 'Turns a room on or off.',
        input: z.object({ room: z.string(), on: z.boolean() }),
        output: z.object({ ok: z.boolean() }),
        mutates: true,
      }),
      (input) => {
        switched.push(input)
        return { ok: true }
      },
    ),
  ],
})

let ids = 0
const denOff = (): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name: 'lights_set',
  input: { room: 'den', on: false },
  caller: { type: 'direct' },
})
/** Never answers: the core asking dies here. */
const hang = () => new Promise<never>(() => undefined)

let next = 5000
const msg = (text: string): TgUpdate => ({
  update_id: next++,
  message: {
    message_id: next,
    chat: { id: CHAT, type: 'private' },
    text,
    date: Math.floor(Date.now() / 1000),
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

/** A Telegram whose sends land, then never come back: core dies right after a reply went out. */
class DiesAfterSend extends FakeTelegramClient {
  override sendMessage(body: SendMessage): Promise<{ message_id: number }> {
    void super.sendMessage(body)
    return hang()
  }
}

let running: TelegramService[] = []
afterEach(async () => {
  for (const s of running) await s.stop()
  running = []
  switched = []
})

/** One data home, and a core's Telegram door on it, as many times as the test boots one. */
async function home(respond: FakeResponder) {
  const t = await testApp({ plugins: [lights], respond })
  const store = new TelegramStore(t.db)
  await store.update({ mode: 'on', chatId: CHAT })
  const log = silentLogger()
  const boot = async (client: FakeTelegramClient) => {
    const confirms = new ConfirmService({ db: t.db, client, log })
    const service = new TelegramService({
      bot: { key: 'dev', client: 'fake' },
      client,
      store,
      dispatch: new TelegramDispatch({
        client,
        assistant: t.assistant,
        log,
        commands: new PluginCommands(t.host, log),
        confirms,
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
    return service
  }
  const rows = () => t.db.orm.select().from(telegramUpdates).all()
  return { t, boot, rows }
}

const texts = (client: FakeTelegramClient) => client.delivered.map((m) => m.text)

describe('a restart loses no message (#202)', () => {
  it('answers three messages sent while core restarts, each once', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const asked: string[] = []
    const h = await home(async (params) => {
      const said = JSON.stringify(params.messages.at(-1)?.content)
      const word = ['first', 'second', 'third'].find((w) => said.includes(w)) ?? '?'
      asked.push(word)
      // The first answer is still being written when the stop comes.
      if (word === 'first') await gate
      return { text: `Answer to ${word}` }
    })
    const telegram = h.t.fakeTelegram
    const a = await h.boot(telegram)
    telegram.push(msg('first'))
    telegram.push(msg('second'))
    await vi.waitFor(() => {
      expect(asked).toEqual(['first'])
    })
    const stopping = a.stop()
    // Sent while core is down: Telegram keeps it.
    telegram.push(msg('third'))
    // The first answer is done within the stop's grace; the second never began.
    release()
    await stopping
    expect(texts(telegram)).toEqual(['Answer to first'])

    const b = await h.boot(telegram)
    await vi.waitFor(() => {
      expect(texts(telegram)).toHaveLength(3)
    })
    await b.idle()
    expect(texts(telegram)).toEqual(['Answer to first', 'Answer to second', 'Answer to third'])
    expect(asked).toEqual(['first', 'second', 'third'])
    // Every one done, and no one's words kept.
    expect(h.rows().map((r) => [r.state, r.payload])).toEqual([
      ['done', null],
      ['done', null],
      ['done', null],
    ])
  })

  it('reports a turn cut off after a write, and runs it again only on Run, once', async () => {
    const rounds = [
      () => ({ content: [denOff()] }),
      hang,
      () => ({ content: [denOff()] }),
      () => ({ text: 'The den is off.' }),
    ]
    const h = await home(() => (rounds.shift() ?? hang)())
    const first = new FakeTelegramClient()
    await h.boot(first)
    first.push(msg('den off'))
    // The write landed, then core died while Claude wrote the answer.
    await vi.waitFor(() => {
      expect(switched).toHaveLength(1)
      expect(h.t.fakeAi.requests).toHaveLength(2)
    })

    const telegram = new FakeTelegramClient()
    const b = await h.boot(telegram)
    await vi.waitFor(() => {
      expect(telegram.delivered).toHaveLength(1)
    })
    const report = telegram.delivered[0]
    expect(report?.text).toBe(
      '⚠️ I was stopped while answering <code>den off</code>, so I may not have finished.\n\n' +
        'What ran before that:\n- Done: Switch a room\nRun it again?',
    )
    // Not run again by itself: no write, no AI call.
    expect(switched).toHaveLength(1)
    expect(h.t.fakeAi.requests).toHaveLength(2)

    const run = report?.reply_markup?.inline_keyboard[0]?.[0]?.callback_data ?? ''
    expect(run).toMatch(/^wc:\d+:run$/)
    telegram.push(press(run))
    await vi.waitFor(() => {
      expect(texts(telegram)).toContain('The den is off.')
    })
    await b.idle()
    telegram.push(press(run))
    await vi.waitFor(() => {
      expect(texts(telegram)).toContain('That already ran.')
    })
    expect(switched).toHaveLength(2)
  })

  it('reports, and does not repeat, a turn whose answer went out just before a crash', async () => {
    const rounds = [() => ({ content: [denOff()] }), () => ({ text: 'The den is off.' })]
    const h = await home(() => (rounds.shift() ?? hang)())
    const dying = new DiesAfterSend()
    await h.boot(dying)
    dying.push(msg('den off'))
    await vi.waitFor(() => {
      expect(texts(dying)).toEqual(['The den is off.'])
    })

    const telegram = new FakeTelegramClient()
    await h.boot(telegram)
    await vi.waitFor(() => {
      expect(telegram.delivered).toHaveLength(1)
    })
    expect(telegram.delivered[0]?.text).toMatch(
      /^⚠️ I was stopped while answering <code>den off<\/code>.*\n- Done: Switch a room\n/s,
    )
    expect(switched).toHaveLength(1)
    expect(h.t.fakeAi.requests).toHaveLength(2)
  })
})
