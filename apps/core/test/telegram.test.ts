import {
  ActionError,
  defineAction,
  defineCommand,
  defineManifest,
  definePlugin,
  implement,
  MAX_BUTTON_DATA_BYTES,
  SDK_API_VERSION,
  type PluginDef,
} from '@silas/sdk'
import Anthropic from '@anthropic-ai/sdk'
import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { FakeReply } from '../src/ai/fake-client.ts'
import { NOT_NOTED_LINE } from '../src/assistant/assistant.ts'
import { ChatMemory } from '../src/assistant/memory.ts'
import { ConfirmService } from '../src/confirm/service.ts'
import { toolName } from '../src/plugins/tools.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import { SecretStore } from '../src/secrets/store.ts'
import type { TgUpdate } from '../src/telegram/client.ts'
import {
  parseUpdates,
  TelegramError,
  TelegramNotConfigured,
  TelegramUnreachable,
  telegramClient,
} from '../src/telegram/client.ts'
import { EDITED_LINE, FAILED_LINE, QUOTE_CHARS, quotedOf } from '../src/telegram/kinds.ts'
import { PluginCommands, toTelegram } from '../src/telegram/commands.ts'
import {
  capLine,
  commandName,
  FAULT_LINE,
  STILL_WORKS,
  TelegramDispatch,
} from '../src/telegram/dispatch.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { md2html, PART_CHARS, plain, sendReply, split } from '../src/telegram/format.ts'
import { TelegramJournal } from '../src/telegram/journal.ts'
import { TelegramService, type TelegramStatus } from '../src/telegram/service.ts'
import { TelegramStore } from '../src/telegram/store.ts'
import { setTelegramMode, setTelegramProfile, telegramStatus } from '../src/ops/telegram.ts'
import { startCore } from '../src/core.ts'
import {
  examplePlugin,
  silentLogger,
  tempHome,
  testApp,
  testConfig,
  type TestApp,
} from './helpers.ts'

const CHAT = 4242

let next = 100
const text = (t: string, chat = CHAT, type = 'private'): TgUpdate => ({
  update_id: next++,
  message: { message_id: next, chat: { id: chat, type }, text: t },
})
const press = (data: string, chat = CHAT): TgUpdate => ({
  update_id: next++,
  callback_query: {
    id: `cb${String(next)}`,
    data,
    message: { message_id: 1, chat: { id: chat, type: 'private' } },
  },
})

const noWait = () => Promise.resolve()

const START = Date.UTC(2030, 0, 1)

/**
 * A clock the test owns, so minutes of failed polls pass at once: every wait the poller asks
 * for is noted in `waits` and moves the clock on by that much.
 */
function testClock() {
  const clock = {
    waits: [] as number[],
    elapsed: 0,
    /** Called at the start of each wait, while the poller is in its failed state. */
    onWait: null as (() => void) | null,
    at: (ms: number) => new Date(START + ms).toISOString(),
    now: () => new Date(START + clock.elapsed),
    sleep: (ms: number) => {
      clock.onWait?.()
      clock.waits.push(ms)
      clock.elapsed += ms
      return Promise.resolve()
    },
  }
  return clock
}

/** A service over a test app's fake client and store, switched on, with the waits removed. */
async function serviceFor(
  t: TestApp,
  opts: {
    client?: FakeTelegramClient
    clock?: ReturnType<typeof testClock>
    turnMs?: number
    graceMs?: number
  } = {},
) {
  const { turnMs, graceMs } = opts
  const client = opts.client ?? t.fakeTelegram
  const store = new TelegramStore(t.db)
  await store.update({ mode: 'on' })
  const service = new TelegramService({
    bot: { key: 'dev', client: 'fake' },
    client,
    store,
    dispatch: new TelegramDispatch({ client, assistant: t.assistant, log: silentLogger() }),
    journal: new TelegramJournal(t.db),
    log: silentLogger(),
    sleep: opts.clock?.sleep ?? noWait,
    ...(opts.clock === undefined ? {} : { now: opts.clock.now }),
    ...(turnMs === undefined ? {} : { turnMs: () => turnMs }),
    ...(graceMs === undefined ? {} : { graceMs }),
  })
  return { service, store, client }
}

let running: TelegramService[] = []
afterEach(async () => {
  for (const s of running) await s.stop()
  running = []
})
const started = async (s: TelegramService) => {
  running.push(s)
  await s.start()
  // Presses in the poll that catches up after a start are late (#86): tests press after it.
  if (s.status().state !== 'off') {
    await vi.waitFor(() => {
      expect(s.caughtUp()).toBe(true)
    })
  }
  return s
}

describe('Telegram polling', () => {
  it('stays completely silent while switched off', async () => {
    const t = await testApp()
    await started(t.telegram)
    expect(t.telegram.status().state).toBe('off')
    expect(t.fakeTelegram.calls).toEqual([])
    expect((await t.telegram.view()).mode).toBe('off')
  })

  it('captures the chat from a private /start with the code, then answers in order', async () => {
    const t = await testApp({ respond: () => ({ text: 'The **kitchen** is on.' }) })
    await t.assistant.store.update({ rules: [{ text: 'Be brief.', on: true, from: 'hub' }] })
    const { service, store, client } = await serviceFor(t)
    await started(service)
    client.push(text(`/start ${(await service.pair()).code}`))
    client.push(text('lights?'))
    client.push(press('wb:/rules'))
    await vi.waitFor(() => {
      expect(client.sent).toHaveLength(4)
    })
    expect((await store.get()).chatId).toBe(CHAT)
    // Commands keep their order; the assistant's answer comes when its turn ends (#194).
    const answer = 'The <b>kitchen</b> is on.'
    const lines = client.sent.map((m) => m.text.split('\n')[0])
    expect(lines.filter((l) => l !== answer)).toEqual([
      'Silas here, online ✅ This chat is now the only one I answer.',
      '<b>Silas</b>, your coach for focus, routines and habits',
      '<b>Your rules</b>',
    ])
    expect(lines).toContain(answer)
    expect(client.sent.every((m) => m.chat_id === CHAT && m.parse_mode === 'HTML')).toBe(true)
    expect(client.calls.some((c) => c.method === 'sendChatAction')).toBe(true)
    expect(client.calls.filter((c) => c.method === 'answerCallbackQuery')).toHaveLength(1)
    expect(service.status()).toMatchObject({
      state: 'polling',
      lastUpdateAt: expect.any(String) as unknown,
    })
  })

  it('saves the offset after each batch, so a restart neither repeats nor loses an update', async () => {
    const t = await testApp()
    const { service, store, client } = await serviceFor(t)
    await store.update({ chatId: CHAT })
    await started(service)
    const updates = [text('/reset'), text('/reset')]
    for (const u of updates) client.push(u)
    await vi.waitFor(async () => {
      expect((await store.get()).offset).toBe((updates[1]?.update_id ?? 0) + 1)
    })
    await service.stop()

    const again = new FakeTelegramClient()
    const { service: second } = await serviceFor(t, { client: again })
    await started(second)
    await vi.waitFor(() => {
      expect(again.calls[0]).toEqual({
        method: 'getUpdates',
        offset: (updates[1]?.update_id ?? 0) + 1,
      })
    })
  })

  it('ignores every other chat, and never captures a group', async () => {
    const t = await testApp()
    const { service, store, client } = await serviceFor(t)
    await started(service)
    client.push(text('/start', 99, 'group'))
    client.push(text('hi', 99, 'group'))
    await store.update({ chatId: CHAT })
    client.push(text('hello', 77))
    client.push(press('wb:/rules', 77))
    client.push(text('/reset'))
    await vi.waitFor(() => {
      expect(client.sent).toHaveLength(1)
    })
    expect(client.sent[0]?.text).toBe('🧹 Conversation memory cleared.')
    expect(t.fakeAi.requests).toEqual([])
  })

  /** Starts a poller on a test clock, with `outage` failing its polls, and notes each wait. */
  async function failingPoller(outage: (elapsed: number) => Error | undefined) {
    const t = await testApp()
    const clock = testClock()
    const { service, store, client } = await serviceFor(t, { clock })
    await store.update({ chatId: CHAT })
    const during: TelegramStatus[] = []
    clock.onWait = () => during.push(service.status())
    client.outage = (method) => (method === 'getUpdates' ? outage(clock.elapsed) : undefined)
    await started(service)
    /** Resolves once the poller has taken a message again and answered it. */
    const answers = async () => {
      client.push(text('/reset'))
      await vi.waitFor(() => {
        expect(client.sent).toHaveLength(1)
      })
    }
    const polls = () => client.calls.filter((c) => c.method === 'getUpdates').length
    return { service, clock, during, answers, polls }
  }
  const MINUTE = 60_000

  it('keeps trying through five minutes of 409 conflicts, then polls again with no restart', async () => {
    const { service, clock, during, answers, polls } = await failingPoller((elapsed) =>
      elapsed < 5 * MINUTE
        ? new TelegramError('getUpdates', 409, 'Conflict: terminated by other getUpdates request')
        : undefined,
    )
    await answers()
    // Four quick tries, then one a minute: eight failed polls in five minutes, not a tight loop.
    expect(clock.waits).toEqual([5_000, 10_000, 20_000, 40_000, MINUTE, MINUTE, MINUTE, MINUTE])
    // One more: the catch-up poll that takes what waited during the outage (#86).
    expect(polls()).toBeLessThanOrEqual(clock.waits.length + 3)
    expect(new Set(during.map((s) => s.state))).toEqual(new Set(['conflict']))
    expect(during[0]).toMatchObject({
      reason: expect.stringMatching(/another poller/) as unknown,
      lastErrorCode: 409,
      failures: 1,
      stateSince: clock.at(0),
      retryAt: clock.at(5_000),
    })
    expect(service.status()).toMatchObject({
      state: 'polling',
      reason: null,
      failures: 0,
      retryAt: null,
      lastPollAt: clock.at(clock.elapsed),
    })
  })

  it('names a missing and a refused token, and looks again once a minute', async () => {
    const { service, clock, during, answers } = await failingPoller((elapsed) =>
      elapsed < 2 * MINUTE
        ? new TelegramNotConfigured('No "telegram.dev-bot-token" bot token is stored.')
        : elapsed < 5 * MINUTE
          ? new TelegramError('getUpdates', 401, 'Unauthorized')
          : undefined,
    )
    await answers()
    expect(clock.waits).toEqual([MINUTE, MINUTE, MINUTE, MINUTE, MINUTE])
    expect(during.map((s) => s.state)).toEqual([
      'no-token',
      'no-token',
      'unauthorized',
      'unauthorized',
      'unauthorized',
    ])
    expect(during[2]).toMatchObject({
      reason: 'Telegram refused the "telegram.dev-bot-token" bot token (401)',
      lastErrorCode: 401,
      stateSince: clock.at(2 * MINUTE),
    })
    expect(service.status().state).toBe('polling')
  })

  it('waits as long as a 429 asks, and backs off from other errors up to a minute', async () => {
    const failures = [
      new TelegramError('getUpdates', 429, 'Too Many Requests: retry after 90', 90),
      new TelegramError('getUpdates', 429, 'Too Many Requests: retry after 3', 3),
      ...Array.from({ length: 4 }, () => new TelegramError('getUpdates', 502, 'Bad Gateway')),
    ]
    const { service, clock, during, answers } = await failingPoller(() => failures.shift())
    await answers()
    // Telegram's 90 seconds beat core's 5; core's 10 beat Telegram's 3; then 20, 40 and a minute.
    expect(clock.waits).toEqual([90_000, 10_000, 20_000, 40_000, MINUTE, MINUTE])
    expect(during.map((s) => [s.state, s.reason])).toEqual([
      ['rate-limited', 'Telegram asked core to slow down (429)'],
      ['rate-limited', 'Telegram asked core to slow down (429)'],
      ...Array.from({ length: 4 }, () => ['error', 'polling failed (502)']),
    ])
    expect(service.status()).toMatchObject({ state: 'polling', lastErrorCode: 502 })
  })

  it('keeps polling after a failure while taking an update in', async () => {
    const t = await testApp()
    const clock = testClock()
    const { service, store, client } = await serviceFor(t, { clock })
    await store.update({ chatId: CHAT })
    // Saving the offset fails once, as a busy database would make it.
    vi.spyOn(store, 'update').mockRejectedValueOnce(new Error('database is locked'))
    await started(service)
    client.push(text('/reset'))
    await vi.waitFor(() => {
      expect(clock.waits).toEqual([5_000])
    })
    client.push(text('/reset'))
    await vi.waitFor(() => {
      expect(client.sent).toHaveLength(2)
    })
    expect(service.status()).toMatchObject({ state: 'polling', failures: 0 })
  })

  it('the real client reads the token on every call, and carries the wait Telegram asks for', async () => {
    const t = await testApp()
    const secrets = await SecretStore.open(t.db, randomBytes(32), new Scrubber())
    const name = 'telegram.dev-bot-token'
    const client = telegramClient(secrets, name, new Scrubber())
    const urls: string[] = []
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      urls.push(String(input instanceof Request ? input.url : input))
      return Promise.resolve(
        urls.length === 1
          ? Response.json(
              { ok: false, error_code: 429, description: 'slow', parameters: { retry_after: 7 } },
              { status: 429 },
            )
          : Response.json({ ok: true, result: [] }),
      )
    })
    try {
      const { signal } = new AbortController()
      await secrets.set(name, ['first', 'synthetic', 'token'].join('-'))
      await expect(client.getUpdates(0, 0, signal)).rejects.toMatchObject({
        code: 429,
        retryAfter: 7,
      })
      // A token replaced while core runs (`cli secrets set`) is used by the very next call.
      await secrets.set(name, ['second', 'synthetic', 'token'].join('-'))
      expect(await client.getUpdates(0, 0, signal)).toEqual([])
      expect(urls[1]).toContain(['second', 'synthetic', 'token'].join('-'))
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe('Telegram commands', () => {
  let t: TestApp
  let client: FakeTelegramClient
  beforeEach(async () => {
    t = await testApp({ respond: () => ({ text: 'Fine.' }) })
    ;({ client } = await serviceFor(t))
  })
  const dispatch = () =>
    new TelegramDispatch({ client, assistant: t.assistant, log: silentLogger() })
  const say = async (s: string) => {
    await dispatch().message(CHAT, s, new AbortController().signal)
    return client.sent.at(-1)?.text
  }

  it('answers its own commands as v0.1 does', async () => {
    expect(await say('/ask')).toBe('Usage: /ask &lt;question&gt; — or just type a question.')
    expect(await say('/ask@WidgetBot how are things')).toBe('Fine.')
    expect(t.fakeAi.requests.at(-1)?.model).toBe('claude-haiku-5-5')
    // /think asks with the escalation model (#139).
    expect(await say('/think')).toMatch(/^Usage: \/think/)
    expect(await say('/think how are things')).toBe('Fine.')
    expect(t.fakeAi.requests.at(-1)?.model).toBe('claude-sonnet-5-5')
    expect(await say('/reset')).toBe('🧹 Conversation memory cleared.')
    await t.assistant.store.update({ rules: [] })
    expect(await say('/rules')).toMatch(/^No rules yet\. Say "from now on …" to teach me one\./)
    await t.assistant.store.update({
      rules: [
        { text: 'Be <brief>.', on: true, from: 'hub' },
        { text: 'Off.', on: false, from: 'hub' },
      ],
    })
    expect(await say('/rules')).toMatch(
      /^<b>Your rules<\/b>\n✅ 1\. Be &lt;brief&gt;\.\n⏸ 2\. Off\.\n/,
    )
    expect(await say('/help')).toMatch(
      /^<b>Silas<\/b>, your coach for focus, routines and habits\n/,
    )
    await t.assistant.store.update({ name: 'Ada <3' })
    expect(await say('/help')).toMatch(/^<b>Ada &lt;3<\/b>, your coach/)
  })

  it('says so for an unknown command, or a button no one answers (an old v0.1 one)', async () => {
    expect(await say('/status')).toBe('Unknown command. /help lists what I can do.')
    await dispatch().callback(CHAT, press('hoff:3'), 'hoff:3', new AbortController().signal)
    expect(client.sent.at(-1)?.text).toBe('That button no longer works. /help lists what I can do.')
  })

  it('passes an error the owner can act on, and hides one that is a bug', async () => {
    const failing = await testApp({
      respond: () => {
        throw new Error('internal detail')
      },
    })
    await new TelegramDispatch({
      client,
      assistant: failing.assistant,
      log: silentLogger(),
    }).message(CHAT, 'hi', new AbortController().signal)
    expect(client.sent.at(-1)?.text).toBe(FAULT_LINE)
  })

  it('says plainly when the AI is down or something broke, and Try again asks once more (#1439)', async () => {
    let fail: Error | null = new Anthropic.APIConnectionError({ message: 'offline' })
    const app = await testApp({
      respond: () => {
        if (fail !== null) throw fail
        return { text: 'Back now.' }
      },
    })
    const log = silentLogger()
    const confirms = new ConfirmService({ db: app.db, client, log })
    const d = new TelegramDispatch({ client, assistant: app.assistant, log, confirms })
    const signal = new AbortController().signal
    const retry = (n: number) => [[{ text: '↻ Try again', callback_data: `wc:${String(n)}:run` }]]

    await d.message(CHAT, 'how was the week?', signal)
    expect(client.sent.at(-1)?.text).toBe(`⚠️ Could not reach Claude. ${STILL_WORKS}`)
    expect(client.sent.at(-1)?.reply_markup?.inline_keyboard).toEqual(retry(1))
    fail = new Error('internal detail')
    await d.message(CHAT, 'and now?', signal)
    expect(client.sent.at(-1)?.text).toBe(FAULT_LINE)
    expect(client.sent.at(-1)?.reply_markup?.inline_keyboard).toEqual(retry(2))

    // A late message that fails gets the plain line and no Try again: it would run as if just
    // sent, with nothing held (#86).
    const late = { sentAt: new Date(Date.now() - 3 * 3_600_000), ageMs: 3 * 3_600_000 }
    await d.message(CHAT, 'switch the den off', signal, 'text', undefined, late)
    expect(client.sent.at(-1)?.text).toBe(FAULT_LINE)
    expect(client.sent.at(-1)?.reply_markup).toBeUndefined()

    fail = null
    await d.callback(CHAT, press('wc:1:run'), 'wc:1:run', signal)
    expect(client.sent.at(-1)?.text).toBe('Back now.')
    expect(JSON.stringify(app.fakeAi.requests.at(-1)?.messages.at(-1))).toContain(
      'how was the week?',
    )
    const edits = client.calls.flatMap((c) => (c.method === 'editMessage' ? [c.body.text] : []))
    expect(edits.at(-1)).toBe('↻ Tried again. The answer is below.')
  })

  it('offers no Try again when a turn’s change went through and noting it failed', async () => {
    let runs = 0
    const tally = definePlugin({
      manifest: defineManifest({
        id: 'tally',
        name: 'Tally',
        version: '0.1.0',
        description: 'Invented counts.',
        apiVersion: SDK_API_VERSION,
      }),
      actions: [
        implement(
          defineAction({
            name: 'tally.add',
            description: 'Adds one zorb.',
            input: z.object({}),
            output: z.object({ count: z.number() }),
            mutates: true,
          }),
          () => ({ count: ++runs }),
        ),
      ],
    })
    const replies: FakeReply[] = [
      {
        content: [
          {
            type: 'tool_use',
            id: 'toolu_1',
            name: toolName('tally.add'),
            input: {},
            caller: { type: 'direct' },
          },
        ],
      },
      { text: 'Added.' },
    ]
    const app = await testApp({ plugins: [tally], respond: () => replies.shift() ?? { text: 'x' } })
    const log = silentLogger()
    const confirms = new ConfirmService({ db: app.db, client, log })
    const d = new TelegramDispatch({ client, assistant: app.assistant, log, confirms })
    const remember = vi
      .spyOn(ChatMemory.prototype, 'remember')
      .mockRejectedValueOnce(
        Object.assign(new Error('database is locked'), { name: 'SqliteError' }),
      )
    try {
      await d.message(CHAT, 'add a tally zorb', new AbortController().signal)
    } finally {
      remember.mockRestore()
    }
    expect(runs).toBe(1)
    // A press would run the message, and its change, a second time.
    expect(client.sent.at(-1)?.text).toBe(`⚠️ ${NOT_NOTED_LINE}`)
    expect(client.sent.at(-1)?.reply_markup).toBeUndefined()
  })

  it('names the AI budget and the question limit without a figure, and says what still works', async () => {
    const cap = (what: string, after = '') =>
      `This would pass the ${what} of $1.00: $0.99 is spent or in progress today, and this call could cost up to $0.05.${after}`
    expect(capLine(cap('daily AI cap', ' It resets at midnight.'))).toBe(
      `⛔ Today's AI budget is used up; it starts again at midnight. ${STILL_WORKS}`,
    )
    expect(capLine(cap('daily AI cap for telegram'))).toMatch(/^⛔ Today's AI budget/)
    expect(capLine(cap('monthly AI cap'))).toBe(
      `⛔ This month's AI budget is used up; it starts again on the 1st. ${STILL_WORKS}`,
    )
    expect(capLine(cap('total AI cap'))).toBe(`⛔ The AI budget is used up. ${STILL_WORKS}`)

    const app = await testApp({ respond: () => ({ text: 'Fine.' }) })
    await app.assistant.store.update({ limits: { asksPerDay: 1 } })
    const d = new TelegramDispatch({ client, assistant: app.assistant, log: silentLogger() })
    await d.message(CHAT, 'one', new AbortController().signal)
    await d.message(CHAT, 'two', new AbortController().signal)
    expect(client.sent.at(-1)?.text).toBe(
      `Daily limit of 1 questions reached. Resets at midnight. ${STILL_WORKS}`,
    )
  })

  it('names commands for the log without their text', () => {
    expect(commandName('/plan swap rice for quinoa')).toBe('/plan')
    expect(commandName('/Hue@WidgetBot off')).toBe('/hue')
    expect(commandName('lights off')).toBe('ask')
    // A digit is allowed in a command's name (the SDK's COMMAND_NAME), so its limit is found.
    expect(commandName('/top3 today')).toBe('/top3')
  })
})

describe('Plugin commands (ADR-0014)', () => {
  const manifest = (id: string) =>
    defineManifest({
      id,
      name: id,
      version: '0.1.0',
      description: 'test',
      apiVersion: SDK_API_VERSION,
    })

  async function setup(plugins?: PluginDef[]) {
    const t = await testApp({
      respond: () => ({ text: 'Fine.' }),
      ...(plugins === undefined ? {} : { plugins }),
    })
    const client = new FakeTelegramClient()
    const dispatch = new TelegramDispatch({
      client,
      assistant: t.assistant,
      log: silentLogger(),
      commands: new PluginCommands(t.host, silentLogger()),
    })
    const signal = new AbortController().signal
    const say = async (s: string) => {
      await dispatch.message(CHAT, s, signal)
      return client.sent.at(-1)
    }
    const tap = async (data: string) => {
      await dispatch.callback(CHAT, press(data), data, signal)
      return client.sent.at(-1)
    }
    return { t, client, say, tap }
  }

  it('answers a plugin’s command and its buttons, without the assistant', async () => {
    const { t, say, tap } = await setup()
    const reply = await say('/echo@WidgetBot a <b> & c')
    expect(reply?.text).toBe('<b>Echo:</b> a &lt;b&gt; &amp; c')
    expect(reply?.reply_markup).toEqual({
      inline_keyboard: [[{ text: 'Ping', callback_data: 'wb:/echo ping' }]],
    })
    expect((await tap('wb:/echo ping'))?.text).toBe('<b>Echo:</b> ping')
    expect((await say('/echo'))?.text).toBe('Usage: /echo &lt;text&gt;')
    // The text after the command goes as typed: its line breaks too.
    expect((await say('/echo first line\nsecond  line '))?.text).toBe(
      '<b>Echo:</b> first line\nsecond  line',
    )
    expect(t.fakeAi.requests).toEqual([])
  })

  it('lets a plugin claim a whole plain message, and leaves the rest to the assistant', async () => {
    const { t, say } = await setup()
    expect((await say('  Ping '))?.text).toBe('<b>Echo:</b> pong')
    expect(t.fakeAi.requests).toEqual([])
    expect((await say('ping me at noon'))?.text).toBe('Fine.')
    expect(t.fakeAi.requests).toHaveLength(1)
  })

  it('lists each portal in /help with its one line and its commands', async () => {
    const { say } = await setup()
    expect((await say('/help'))?.text).toContain(
      '\n\n<b>Portals</b>\n<b>Example</b> — A fixture plugin that exercises the SDK. Loaded only in dev and tests.\n/echo — Repeats what you send it.',
    )
  })

  it('leaves a message to the assistant when a claim fails, and says when a command fails', async () => {
    const broken = definePlugin({
      manifest: manifest('broken'),
      commands: [
        defineCommand({
          command: 'broken',
          description: 'x',
          timeoutMs: 20,
          run: (arg) => {
            if (arg === 'slow') return new Promise(() => undefined)
            if (arg === 'refuse') throw new ActionError('nope', 'Not like <that>.')
            if (arg === 'long')
              return { text: 'x', buttons: [[{ text: 'x', command: `/${'x'.repeat(70)}` }]] }
            throw new Error('a bug')
          },
          claim: () => {
            throw new Error('a bug')
          },
        }),
      ],
    })
    const { t, say } = await setup([broken])
    expect((await say('anything'))?.text).toBe('Fine.')
    expect(t.fakeAi.requests).toHaveLength(1)
    expect((await say('/broken refuse'))?.text).toBe('⚠️ Not like &lt;that&gt;.')
    expect((await say('/broken slow'))?.text).toBe('⚠️ /broken took too long to answer.')
    // Its reply can't be shown (a button over the limit), but it ran: the line says so.
    expect((await say('/broken long'))?.text).toBe(
      '⚠️ /broken ran, but its reply could not be shown.',
    )
    // A fault may come after the command wrote: the line says so (BR-4), never the fault line.
    expect((await say('/broken'))?.text).toBe(
      '⚠️ /broken failed, and may have saved part of it. Check before sending it again.',
    )
  })

  it('never offers Try again for a command that ran: its reply could not be shown, or it failed', async () => {
    let runs = 0
    const counted = definePlugin({
      manifest: manifest('counted'),
      commands: [
        defineCommand({
          command: 'counted',
          description: 'x',
          run: (arg) => {
            runs++
            // A fault after the write: a later read that fails, a bug after the insert.
            if (arg === 'fail') throw new TypeError('synthetic fault after the write')
            // A button built from data that came out too long.
            return { text: 'Saved.', buttons: [[{ text: 'Undo', command: `/${'x'.repeat(100)}` }]] }
          },
        }),
      ],
    })
    const t = await testApp({ plugins: [counted] })
    const client = new FakeTelegramClient()
    const log = silentLogger()
    const dispatch = new TelegramDispatch({
      client,
      assistant: t.assistant,
      log,
      commands: new PluginCommands(t.host, log),
      confirms: new ConfirmService({ db: t.db, client, log }),
    })
    await dispatch.message(CHAT, '/counted', new AbortController().signal)
    expect(runs).toBe(1)
    // No button under it: a press would run the command, and its write, a second time.
    expect(client.sent.at(-1)?.text).toBe('⚠️ /counted ran, but its reply could not be shown.')
    expect(client.sent.at(-1)?.reply_markup).toBeUndefined()

    await dispatch.message(CHAT, '/counted fail', new AbortController().signal)
    expect(runs).toBe(2)
    expect(client.sent.at(-1)?.text).toBe(
      '⚠️ /counted failed, and may have saved part of it. Check before sending it again.',
    )
    expect(client.sent.at(-1)?.reply_markup).toBeUndefined()
  })
})

describe('Plugin command replies', () => {
  it('turns Markdown into HTML and buttons into "wb:" data', () => {
    expect(
      toTelegram({
        text: '**3** today\n- one',
        buttons: [[{ text: 'Go', command: '/x go' }], []],
      }),
    ).toEqual({
      text: '<b>3</b> today\n• one',
      buttons: [[{ text: 'Go', callback_data: 'wb:/x go' }]],
    })
    expect(toTelegram({ text: 'plain' })).toEqual({ text: 'plain' })
  })

  it('refuses a button Telegram or core could not handle', () => {
    expect(() => toTelegram({ text: 'x', buttons: [[{ text: 'A', command: 'x' }]] })).toThrow(
      /must start with "\/"/,
    )
    const fits = `/${'x'.repeat(MAX_BUTTON_DATA_BYTES - 4)}`
    expect(
      toTelegram({ text: 'x', buttons: [[{ text: 'A', command: fits }]] }).buttons,
    ).toHaveLength(1)
    expect(() =>
      toTelegram({ text: 'x', buttons: [[{ text: 'A', command: `${fits}é` }]] }),
    ).toThrow(/over 61 bytes/)
  })
})

describe('Telegram messages', () => {
  it('turns the assistant’s Markdown into Telegram HTML', () => {
    expect(md2html('**Lights**: <off> & `hue_set`\n- one\n* two')).toBe(
      '<b>Lights</b>: &lt;off&gt; &amp; <code>hue_set</code>\n• one\n• two',
    )
    // The blank line before a list stays.
    expect(md2html('Here:\n\n- a\n- b')).toBe('Here:\n\n• a\n• b')
    // A link to a web address becomes words to tap; anything else stays as it was typed.
    const linked = md2html(
      '- Do it · **[▶ how-to](https://example.com/s?q=a+b&x=1)** [x](javascript:y)',
    )
    expect(linked).toBe(
      '• Do it · <b><a href="https://example.com/s?q=a+b&amp;x=1">▶ how-to</a></b> [x](javascript:y)',
    )
    expect(plain(linked)).toBe(
      '• Do it · ▶ how-to (https://example.com/s?q=a+b&x=1) [x](javascript:y)',
    )
  })

  it('keeps a pair of brackets inside a link’s address, and a bracket after the link outside it', () => {
    expect(md2html('See [Zorb](https://example.org/wiki/Zorb_(unit)) here')).toBe(
      'See <a href="https://example.org/wiki/Zorb_(unit)">Zorb</a> here',
    )
    expect(md2html('[Zorb](https://example.org/wiki/Zorb_(unit)#use)')).toBe(
      '<a href="https://example.org/wiki/Zorb_(unit)#use">Zorb</a>',
    )
    // A link inside brackets of the sentence's own: its closing one stays in the text.
    expect(md2html('(see [x](https://example.org/c))')).toBe(
      '(see <a href="https://example.org/c">x</a>)',
    )
  })

  it('splits a long answer, with the buttons on the last part', async () => {
    const client = new FakeTelegramClient()
    const long = Array.from({ length: 100 }, (_, i) => `Line ${String(i)} `.padEnd(50, '.')).join(
      '\n',
    )
    expect(long.length).toBeGreaterThan(5000)
    const buttons = [[{ text: 'Again', callback_data: 'wb:/help' }]]
    await sendReply(client, CHAT, { text: long, buttons })
    expect(client.sent).toHaveLength(2)
    expect(client.sent.map((m) => m.text.length <= PART_CHARS)).toEqual([true, true])
    expect(client.sent[0]?.reply_markup).toBeUndefined()
    expect(client.sent[1]?.reply_markup).toEqual({ inline_keyboard: buttons })
    expect(client.sent.map((m) => m.text).join('\n')).toBe(long)
    expect(split('x'.repeat(PART_CHARS * 2 + 5)).map((p) => p.length)).toEqual([
      PART_CHARS,
      PART_CHARS,
      5,
    ])
  })

  it('never cuts an emoji in half when a long line is split', () => {
    // The cut falls between the emoji's two UTF-16 halves; a lone half isn't valid UTF-8.
    const line = `${'x'.repeat(PART_CHARS - 1)}😀 and on`
    const parts = split(line)
    expect(parts.join('')).toBe(line)
    expect(parts.every((p) => p.length <= PART_CHARS && p.isWellFormed())).toBe(true)
  })

  it('ends a part of a long paragraph at a word’s end, never inside a word', () => {
    const para = 'The glimmer lamp in the zorb room hums softly while the velvet hamster naps. '
      .repeat(60)
      .trim()
    const parts = split(md2html(para))
    expect(parts).toHaveLength(2)
    expect(parts.join('')).toBe(para)
    expect(parts.every((p) => p.length <= PART_CHARS)).toBe(true)
    expect(parts[0]).toMatch(/\s$/)
    expect(parts[1]).toMatch(/^\S/)
  })

  it('never cuts a long line inside an HTML entity or a tag', () => {
    // The cut would fall inside "&amp;", and inside "<b>".
    for (const html of [
      md2html(`${'a'.repeat(PART_CHARS - 3)}&b`),
      md2html(`${'a'.repeat(PART_CHARS - 2)}**zorb**`),
    ]) {
      const parts = split(html)
      expect(parts.join('')).toBe(html)
      expect(parts.every((p) => p.length <= PART_CHARS)).toBe(true)
      expect(parts.filter((p) => /&[a-z]*$|<[^>]*$/.test(p))).toEqual([])
    }
  })

  it('closes the tags open at a cut and opens them again in the next part', () => {
    /** Every tag closed in the order it opened, none left open: valid HTML on its own. */
    const balanced = (html: string): boolean => {
      const open: string[] = []
      for (const [, close, name] of html.matchAll(/<(\/?)([a-z]+)[^>]*>/g)) {
        if (close === '') open.push(name ?? '')
        else if (open.pop() !== name) return false
      }
      return open.length === 0
    }
    const link = 'https://example.org/zorb'
    // The cut falls inside <b>, inside a link's words, and inside <b><code>.
    for (const html of [
      md2html(`**${'b'.repeat(PART_CHARS + 50)}**`),
      md2html(`See [${'l'.repeat(PART_CHARS + 50)}](${link}) now`),
      md2html(`**\`${'c'.repeat(PART_CHARS * 2)}\`**`),
    ]) {
      const parts = split(html)
      expect(parts.length).toBeGreaterThan(1)
      // No part grows past the limit for the tags added, and each stands alone.
      expect(parts.every((p) => p.length <= PART_CHARS)).toBe(true)
      expect(parts.filter((p) => !balanced(p))).toEqual([])
      // Every word kept, in order: only tags were added.
      const words = (h: string) => h.replace(/<[^>]+>/g, '')
      expect(parts.map(words).join('')).toBe(words(html))
    }
    // A plain resend of either part keeps the link's address.
    const parts = split(md2html(`See [${'l'.repeat(PART_CHARS + 50)}](${link}) now`))
    expect(parts.map((p) => plain(p).includes(`(${link})`))).toEqual([true, true])
    expect(parts[1]?.startsWith(`<a href="${link}">`)).toBe(true)
    expect(split(md2html(`**\`${'c'.repeat(PART_CHARS)}\`**`))[0]?.endsWith('</code></b>')).toBe(
      true,
    )
  })

  it('a send that fails twice and then succeeds reaches the chat once (#194)', async () => {
    const client = new FakeTelegramClient()
    const waits: number[] = []
    const sleep = (ms: number) => {
      waits.push(ms)
      return Promise.resolve()
    }
    // Core never reached Telegram, twice: nothing landed, so the third try goes.
    const failures: Error[] = [
      new TelegramUnreachable('sendMessage', false, null),
      new TelegramUnreachable('sendMessage', false, null),
    ]
    client.outage = (method) => (method === 'sendMessage' ? failures.shift() : undefined)
    await sendReply(client, CHAT, { text: 'Done.' }, { sleep })
    expect(client.sent).toHaveLength(3)
    expect(client.delivered.map((m) => m.text)).toEqual(['Done.'])
    expect(waits).toEqual([1_000, 3_000])
    // A 429 waits as long as Telegram asks.
    client.fail('sendMessage', 429, 'Too Many Requests: retry after 7', 1, 7)
    await sendReply(client, CHAT, { text: 'Again.' }, { sleep })
    expect(waits.at(-1)).toBe(7_000)

    // Only a send that surely did not land goes again: never a refusal, nor one that may have.
    failures.push(
      new TelegramError('sendMessage', 403, 'Forbidden: bot was blocked by the user'),
      new TelegramUnreachable('sendMessage', true, null),
      new TelegramError('sendMessage', 502, 'Bad Gateway'),
      new TelegramError('sendMessage', 503, 'Service Unavailable'),
    )
    const tries = async (words: string) => {
      const before = client.sent.length
      const ok = await sendReply(client, CHAT, { text: words }, { sleep }).then(
        () => true,
        () => false,
      )
      return [ok, client.sent.length - before]
    }
    expect(await tries('refused')).toEqual([false, 1])
    expect(await tries('maybe there')).toEqual([false, 1])
    expect(await tries('a gateway gave up')).toEqual([false, 1])
    expect(await tries('unavailable')).toEqual([true, 2])
    expect(client.delivered.map((m) => m.text)).toEqual(['Done.', 'Again.', 'unavailable'])
  })

  it('resends as plain text when Telegram refuses the HTML', async () => {
    const client = new FakeTelegramClient()
    client.rejectHtml = true
    await sendReply(client, CHAT, { text: '<b>Done</b> &amp; dusted &lt;3' })
    expect(client.sent.map((m) => [m.parse_mode, m.text])).toEqual([
      ['HTML', '<b>Done</b> &amp; dusted &lt;3'],
      [undefined, 'Done & dusted <3'],
    ])
  })
})

describe('Telegram in a running core', () => {
  let home: string
  let cleanup: () => Promise<void>
  beforeEach(async () => {
    ;({ home, cleanup } = await tempHome())
  })
  afterEach(async () => {
    await cleanup()
  })

  it('uses only the fake in tests, and never calls Telegram', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    try {
      const config = testConfig(home)
      const first = await startCore(config, { stdout: false })
      await new TelegramStore(first.db).update({ mode: 'on' })
      await first.stop('test')
      const core = await startCore(config, { stdout: false })
      expect(await core.telegram.view()).toMatchObject({
        mode: 'on',
        state: 'polling',
        bot: { key: 'dev', client: 'fake' },
      })
      await core.stop('test')
      const urls = fetchSpy.mock.calls.map(([u]) => String(u instanceof Request ? u.url : u))
      expect(urls.filter((u) => u.includes('telegram.org'))).toEqual([])
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('shows its state to admins only', async () => {
    const t = await testApp()
    const widget = await t.tokens.create('widget:example', ['plugin:example'])
    expect((await t.call('GET', '/v1/telegram', { token: widget.token })).status).toBe(403)
    const res = await t.call('GET', '/v1/telegram', { token: t.admin })
    expect(await res.json()).toEqual({
      mode: 'off',
      chatSet: false,
      bot: { key: 'dev', client: 'fake' },
      pairing: null,
      state: 'off',
      reason: null,
      lastUpdateAt: null,
      lastErrorCode: null,
      stateSince: null,
      lastPollAt: null,
      failures: 0,
      retryAt: null,
    })
  })

  it('cli: enables only with a token', async () => {
    const config = testConfig(home)
    const core = await startCore(config, { stdout: false })
    await core.stop('prepared')
    await expect(setTelegramMode(config, 'on')).rejects.toThrow(
      /No "telegram\.dev-bot-token" bot token is stored\. Run "cli secrets set telegram\.dev-bot-token"/,
    )
    expect((await telegramStatus(config)).mode).toBe('off')

    const again = await startCore(config, { stdout: false })
    await again.secrets.set('telegram.dev-bot-token', ['synthetic', 'bot', 'token'].join('-'))
    await again.stop('prepared')
    expect(await setTelegramMode(config, 'on')).toEqual({
      mode: 'on',
      key: 'dev',
      tokenStored: true,
      chatSet: false,
      offset: 0,
    })
    expect((await setTelegramMode(config, 'off')).mode).toBe('off')
  })

  it('cli: sets the bot profile from the assistant settings, with a token for the real bot', async () => {
    const config = testConfig(home, { devPlugins: true })
    const core = await startCore(config, { stdout: false, plugins: [examplePlugin] })
    await core.assistant.store.update({ name: 'Ada' })
    await core.stop('prepared')
    await expect(setTelegramProfile(config, { plugins: [examplePlugin] })).rejects.toThrow(
      /No "telegram\.dev-bot-token" bot token is stored/,
    )

    const client = new FakeTelegramClient()
    await setTelegramProfile(config, { client, plugins: [examplePlugin] })
    expect(client.calls.map((c) => c.method)).toEqual([
      'setMyName',
      'setMyDescription',
      'setMyShortDescription',
      'setMyCommands',
    ])
    expect(client.calls[0]).toEqual({ method: 'setMyName', name: 'Ada' })
    expect(client.calls[2]).toEqual({
      method: 'setMyShortDescription',
      shortDescription: 'Ada, a coach for focus, routines and habits.',
    })
    const menu = client.calls[3]?.method === 'setMyCommands' ? client.calls[3].commands : []
    // /day first, then the portals' commands, then the rest; /ask is left out (#1439).
    expect(menu.map((c) => c.command)).toEqual([
      'day',
      'echo',
      'think',
      'hold',
      'rules',
      'memory',
      'proposals',
      'automations',
      'finding',
      'reset',
      'help',
    ])
  })
})

describe('Every kind the owner sends (#196)', () => {
  const msg = (fields: Record<string, unknown>, chat = CHAT): TgUpdate => ({
    update_id: next++,
    message: {
      message_id: next,
      chat: { id: chat, type: 'private' },
      date: 1_900_000_000,
      ...fields,
    },
  })

  /** A switched-on service whose chat is set, with each AI request's messages kept in `asked`. */
  async function owned() {
    const asked: string[] = []
    const t = await testApp({
      respond: (params) => {
        asked.push(params.messages.map((m) => JSON.stringify(m.content)).join(' | '))
        return { text: 'Done.' }
      },
    })
    const s = await serviceFor(t)
    await s.store.update({ chatId: CHAT })
    await started(s.service)
    return { ...s, asked }
  }

  it('answers a GIF, a voice note, a document and a location once each, and no stranger', async () => {
    const { client, asked } = await owned()
    client.push(msg({ photo: [{ file_id: 'p', width: 90, height: 90 }] }, 77))
    client.push(msg({ voice: { file_id: 'v' } }, 77))
    client.push(msg({ animation: { file_id: 'a' } }))
    client.push(msg({ voice: { file_id: 'v', duration: 3 } }))
    client.push(msg({ document: { file_id: 'd', file_name: 'notes.txt' } }))
    client.push(msg({ location: { latitude: 1.5, longitude: 2.5 } }))
    await vi.waitFor(() => {
      expect(client.sent).toHaveLength(4)
    })
    expect(client.sent.map((m) => [m.chat_id, m.text.split('.')[0]])).toEqual([
      [CHAT, "I can't read GIFs yet"],
      [CHAT, "Voice notes aren't set up yet"],
      [CHAT, "I can't read files yet"],
      [CHAT, "I can't read locations yet"],
    ])
    expect(asked).toEqual([])
    // A stranger's photo is never fetched (#211).
    expect(client.calls.filter((c) => c.method === 'getFile')).toEqual([])
  })

  it('reads a caption as text, and carries a reply’s quoted text to Silas', async () => {
    const { service, client, asked } = await owned()
    client.push(msg({ document: { file_id: 'd' }, caption: 'what is in the fridge?' }))
    client.push(
      msg({ text: 'yes, that one', reply_to_message: { message_id: 1, text: 'Water the ferns?' } }),
    )
    await vi.waitFor(() => {
      expect(client.sent).toHaveLength(2)
    })
    await service.idle()
    expect(client.sent.map((m) => m.text)).toEqual(['Done.', 'Done.'])
    expect(asked[0]).toContain('what is in the fridge?')
    // The quote is this turn's context; chat memory keeps the caption as the owner sent it.
    expect(asked[1]).toContain(
      String.raw`[Replying to this earlier message:]\n<outside source=\"quote\">\n> Water the ferns?\n</outside>\n[The reply:]\nyes, that one`,
    )
    // Stamped with when it was sent (#637).
    expect(asked[1]).toMatch(/^"\[[^\]]+, today\]\\nwhat is in the fridge\?" \| /)
  })

  it('answers an edit with one line and does not run it; a live location gets none', async () => {
    const { service, client, asked } = await owned()
    client.push({
      update_id: next++,
      edited_message: {
        message_id: 4,
        chat: { id: CHAT, type: 'private' },
        location: { latitude: 1.5, longitude: 2.5 },
      },
    })
    client.push({
      update_id: next++,
      edited_message: {
        message_id: 5,
        chat: { id: CHAT, type: 'private' },
        edit_date: 1_900_000_100,
        text: 'turn the lights off',
      },
    })
    await vi.waitFor(() => {
      expect(client.sent.length).toBeGreaterThan(0)
    })
    await service.idle()
    expect(client.sent.map((m) => m.text)).toEqual([EDITED_LINE])
    expect(asked).toEqual([])
  })

  it('replies plainly to an update that fails, and the poller stays healthy', async () => {
    const { service, store, client } = await owned()
    client.push(text('/reset'))
    await vi.waitFor(() => {
      expect(client.sent).toHaveLength(1)
    })
    vi.spyOn(store, 'get').mockRejectedValueOnce(new Error('database is locked'))
    client.push(text('/reset'))
    await vi.waitFor(() => {
      expect(client.sent).toHaveLength(2)
    })
    expect(client.sent[1]?.text).toBe(FAILED_LINE)
    expect(service.status()).toMatchObject({ state: 'polling', failures: 0 })
  })

  it('cuts a long quote by code points, never through an emoji', () => {
    const words = `${'a'.repeat(QUOTE_CHARS - 1)}🌿 and more`
    const quote = quotedOf({
      message_id: 1,
      chat: { id: CHAT, type: 'private' },
      reply_to_message: { text: words },
    })
    expect(quote).toBe(`${'a'.repeat(QUOTE_CHARS - 1)}🌿…`)
  })

  it('parses leniently, and keeps an update it cannot read as its id', () => {
    const updates = parseUpdates([
      {
        update_id: 1,
        message: { message_id: 1, chat: { id: 9, type: 'private' }, date: 'x', story: {} },
      },
      { update_id: 2, edited_message: { chat: 'not a chat' } },
      { update_id: 'three' },
    ])
    expect(updates.map((u) => u.update_id)).toEqual([1, 2])
    expect(updates[0]?.message).toMatchObject({ message_id: 1, chat: { id: 9 } })
    expect(updates[0]?.message?.date).toBeUndefined()
  })
})

describe('One slow turn holds up nothing (#194)', () => {
  it('a turn past its deadline ends with a reply, and the next message is handled', async () => {
    let aiCallAborted = false
    const t = await testApp({
      respond: (params, signal) =>
        JSON.stringify(params.messages).includes('a slow one')
          ? new Promise((_, reject) => {
              // Like the real API call: it ends only when its signal aborts.
              signal.addEventListener(
                'abort',
                () => {
                  aiCallAborted = true
                  reject(signal.reason as Error)
                },
                { once: true },
              )
            })
          : { text: 'Quick answer.' },
    })
    const { service, store, client } = await serviceFor(t, { turnMs: 200 })
    await store.update({ chatId: CHAT })
    await started(service)
    client.push(text('a slow one'))
    await vi.waitFor(() => {
      expect(client.delivered).toHaveLength(1)
    })
    expect(aiCallAborted).toBe(true)
    expect(client.delivered[0]?.text).toBe(
      '⚠️ This took too long, so I stopped. Nothing ran before that, so nothing was changed.',
    )
    client.push(text('and now?'))
    await vi.waitFor(() => {
      expect(client.delivered).toHaveLength(2)
    })
    expect(client.delivered[1]?.text).toBe('Quick answer.')
  })

  it('a free command sent during a slow AI turn is answered before that turn ends', async () => {
    let release: () => void = () => undefined
    const t = await testApp({
      respond: () =>
        new Promise((resolve) => {
          release = () => {
            resolve({ text: 'Thought it through.' })
          }
        }),
    })
    const { service, store, client } = await serviceFor(t)
    await store.update({ chatId: CHAT })
    await started(service)
    client.push(text('think it through'))
    await vi.waitFor(() => {
      expect(t.fakeAi.requests).toHaveLength(1)
    })
    client.push(text('/help'))
    client.push(press('wb:/rules'))
    await vi.waitFor(() => {
      expect(client.delivered).toHaveLength(2)
    })
    // Answered while the turn still runs; the button stopped spinning when it arrived.
    expect(client.delivered.map((m) => m.text.split('\n')[0])).toEqual([
      '<b>Silas</b>, your coach for focus, routines and habits',
      '<b>Your rules</b>',
    ])
    expect(client.calls.filter((c) => c.method === 'answerCallbackQuery')).toHaveLength(1)
    release()
    await vi.waitFor(() => {
      expect(client.delivered).toHaveLength(3)
    })
    await service.idle()
    expect(client.delivered.map((m) => m.text)[2]).toBe('Thought it through.')
    expect(client.delivered).toHaveLength(3)
    expect(t.fakeAi.requests).toHaveLength(1)
  })
  it("a task that ignores its signal can't hold its lane past the deadline", async () => {
    const t = await testApp({
      respond: (params) =>
        JSON.stringify(params.messages).includes('stuck')
          ? new Promise(() => undefined) // never ends, whatever its signal says
          : { text: 'Next.' },
    })
    const { service, store, client } = await serviceFor(t, { turnMs: 50, graceMs: 50 })
    await store.update({ chatId: CHAT })
    await started(service)
    client.push(text('stuck'))
    client.push(text('next one'))
    await vi.waitFor(() => {
      expect(client.delivered.map((m) => m.text)).toEqual(['Next.'])
    })
  })
})

describe('Answers as they are written (#210)', () => {
  // A synthetic answer long enough for two parts, with Markdown the reply turns into HTML.
  const answer = Array.from({ length: 90 }, (_, i) =>
    `- **Step ${String(i + 1)}**: water the <synthetic> plant & wait`.padEnd(60, '.'),
  ).join('\n')
  const dispatchFor = (t: TestApp, client: FakeTelegramClient) =>
    new TelegramDispatch({
      client,
      assistant: t.assistant,
      log: silentLogger(),
      drafts: { everyMs: 0 },
    })
  /** What the chat shows when the same answer is sent whole, as before #210. */
  const unstreamed = async () => {
    const before = new FakeTelegramClient()
    await sendReply(before, CHAT, { text: md2html(answer) })
    return before.delivered
  }

  it('shows a long answer in steps, then sends it exactly as before', async () => {
    let round = 0
    const t = await testApp({
      respond: () =>
        round++ === 0
          ? {
              content: [
                {
                  type: 'tool_use',
                  id: 'toolu_1',
                  name: 'example_echo',
                  input: { text: 'hi' },
                  caller: { type: 'direct' },
                },
              ],
            }
          : { text: answer },
    })
    const client = new FakeTelegramClient()
    await dispatchFor(t, client).message(CHAT, 'how do I water it?', new AbortController().signal)
    const [first, ...steps] = client.drafts
    // While the tool ran, only its portal's name; then the answer, a step at a time.
    expect(first).toEqual({ chat_id: CHAT, draft_id: first?.draft_id, text: 'Checking Example…' })
    expect(steps.length).toBeGreaterThan(10)
    expect(steps.every((d) => d.parse_mode === 'HTML' && d.text.length > 0)).toBe(true)
    expect(new Set(client.drafts.map((d) => d.draft_id)).size).toBe(1)
    // Every draft went before the reply, and the reply is the unstreamed one, exactly.
    const reply = client.calls.findIndex((c) => c.method === 'sendMessage')
    expect(client.calls.findLastIndex((c) => c.method === 'sendMessageDraft')).toBeLessThan(reply)
    expect(client.delivered).toEqual(await unstreamed())
    expect(client.delivered).toHaveLength(2)
    // The same two AI calls as without drafts: showing the answer costs nothing more.
    expect(t.fakeAi.requests).toHaveLength(2)
  })

  it('a draft that fails ends the drafts, and the answer still arrives whole, once', async () => {
    const t = await testApp({ respond: () => ({ text: answer }) })
    const client = new FakeTelegramClient()
    const dispatch = dispatchFor(t, client)
    const ask = () => dispatch.message(CHAT, 'how do I water it?', new AbortController().signal)
    // Telegram can't parse the first draft: the next go as plain text. The fourth gets no clear
    // answer: this answer's drafts end.
    client.fail('sendMessageDraft', 400, "Bad Request: can't parse entities: unclosed tag")
    client.outage = (method) =>
      method === 'sendMessageDraft' && client.drafts.length === 4
        ? new TelegramError('sendMessageDraft', 502, 'Bad Gateway')
        : undefined
    await ask()
    expect(client.drafts.map((d) => d.parse_mode)).toEqual([
      'HTML',
      undefined,
      undefined,
      undefined,
    ])
    const whole = await unstreamed()
    expect(client.delivered).toEqual(whole)
    expect(client.sent).toHaveLength(client.delivered.length)
    // The next answer drafts again, until Telegram refuses one: then none until a restart.
    client.outage = null
    client.fail('sendMessageDraft', 403, 'Forbidden: drafts are not allowed here')
    await ask()
    expect(client.drafts).toHaveLength(5)
    await ask()
    expect(client.drafts).toHaveLength(5)
    expect(client.delivered).toEqual([...whole, ...whole, ...whole])
  })

  it('a turn that is stopped sends no more drafts, and drops the one in flight', async () => {
    const t = await testApp({ respond: () => ({ text: answer }) })
    const client = new FakeTelegramClient()
    const turn = new AbortController()
    const draft = client.sendMessageDraft.bind(client)
    client.sendMessageDraft = async (body) => {
      await draft(body)
      if (client.drafts.length < 3) return
      turn.abort(new Error('core is stopping'))
      // No answer from Telegram: core stopping must not wait the draft's 5 seconds for it.
      await new Promise(() => undefined)
    }
    await dispatchFor(t, client).message(CHAT, 'how do I water it?', turn.signal)
    expect(client.drafts).toHaveLength(3)
    expect(client.delivered.map((m) => m.text)).toEqual([
      '⚠️ I was stopped before I finished (core is stopping). Nothing ran before that, so nothing was changed.',
    ])
  })
})
