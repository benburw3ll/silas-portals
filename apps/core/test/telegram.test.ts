import {
  ActionError,
  defineCommand,
  defineManifest,
  definePlugin,
  MAX_BUTTON_DATA_BYTES,
  SDK_API_VERSION,
  type PluginDef,
} from '@widgetbutler/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TgUpdate } from '../src/telegram/client.ts'
import { TelegramNotConfigured } from '../src/telegram/client.ts'
import { PluginCommands, toTelegram } from '../src/telegram/commands.ts'
import { commandName, TelegramDispatch } from '../src/telegram/dispatch.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { md2html, PART_CHARS, sendReply, split } from '../src/telegram/format.ts'
import { TelegramService } from '../src/telegram/service.ts'
import { TelegramStore } from '../src/telegram/store.ts'
import { setTelegramMode, telegramStatus } from '../src/ops/telegram.ts'
import { startCore } from '../src/core.ts'
import { silentLogger, tempHome, testApp, testConfig, type TestApp } from './helpers.ts'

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

/** A service over a test app's fake client and store, switched on, with the waits removed. */
async function serviceFor(
  t: TestApp,
  opts: { interlock?: () => Promise<string | null>; client?: FakeTelegramClient } = {},
) {
  const client = opts.client ?? t.fakeTelegram
  const store = new TelegramStore(t.db)
  await store.update({ mode: 'on' })
  const service = new TelegramService({
    bot: { key: 'dev', client: 'fake' },
    client,
    store,
    dispatch: new TelegramDispatch({
      client,
      assistant: t.assistant,
      log: silentLogger(),
      forwarder: null,
    }),
    log: silentLogger(),
    interlock: opts.interlock ?? (() => Promise.resolve(null)),
    sleep: noWait,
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

  it('captures the chat from a private /start, then answers messages and buttons in order', async () => {
    const t = await testApp({ respond: () => ({ text: 'The **kitchen** is on.' }) })
    await t.assistant.store.update({ rules: [{ text: 'Be brief.', on: true, from: 'hub' }] })
    const { service, store, client } = await serviceFor(t)
    await started(service)
    client.push(text('/start'))
    client.push(text('lights?'))
    client.push(press('wb:/rules'))
    await vi.waitFor(() => {
      expect(client.sent).toHaveLength(4)
    })
    expect((await store.get()).chatId).toBe(CHAT)
    expect(client.sent.map((m) => m.text.split('\n')[0])).toEqual([
      'WidgetButler is online ✅ This chat is now the only one allowed to control it.',
      '<b>WidgetButler</b>',
      'The <b>kitchen</b> is on.',
      '<b>Your rules</b>',
    ])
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

  it('backs off on 409 conflicts, then stops instead of fighting the other poller', async () => {
    const t = await testApp()
    const { service, client } = await serviceFor(t)
    client.fail('getUpdates', 409, 'Conflict: terminated by other getUpdates request', 5)
    await started(service)
    await vi.waitFor(() => {
      expect(service.status().state).toBe('conflict')
    })
    expect(client.calls.filter((c) => c.method === 'getUpdates')).toHaveLength(5)
    expect(service.status()).toMatchObject({
      lastErrorCode: 409,
      reason: expect.stringMatching(/another poller/) as unknown,
    })
  })

  it('a conflict that clears in time is forgotten, and other errors retry', async () => {
    const t = await testApp()
    const { service, store, client } = await serviceFor(t)
    await store.update({ chatId: CHAT })
    client.fail('getUpdates', 409, 'Conflict', 3)
    client.fail('getUpdates', 502, 'Bad Gateway', 1)
    await started(service)
    client.push(text('/reset'))
    await vi.waitFor(() => {
      expect(client.sent).toHaveLength(1)
    })
    expect(service.status().state).toBe('polling')
  })

  it('refuses to poll while the interlock says another poller may hold the token', async () => {
    const t = await testApp()
    const { service, client } = await serviceFor(t, {
      interlock: () => Promise.resolve('v0.1 still polls'),
    })
    await started(service)
    expect(service.status()).toMatchObject({ state: 'blocked', reason: 'v0.1 still polls' })
    expect(client.calls).toEqual([])
  })

  it('stops when no bot token is stored', async () => {
    const t = await testApp()
    const client = new FakeTelegramClient()
    client.getUpdates = () =>
      Promise.reject(new TelegramNotConfigured('No "telegram.dev-bot-token" bot token is stored.'))
    const { service } = await serviceFor(t, { client })
    await started(service)
    await vi.waitFor(() => {
      expect(service.status().state).toBe('no-token')
    })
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
    new TelegramDispatch({ client, assistant: t.assistant, log: silentLogger(), forwarder: null })
  const say = async (s: string) => {
    await dispatch().message(CHAT, text(s), s, new AbortController().signal)
    return client.sent.at(-1)?.text
  }

  it('answers its own commands as v0.1 does', async () => {
    expect(await say('/ask')).toBe('Usage: /ask &lt;question&gt; — or just type a question.')
    expect(await say('/ask@WidgetBot how are things')).toBe('Fine.')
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
    expect(await say('/help')).toMatch(/^<b>WidgetButler<\/b>\n/)
  })

  it('says a v0.1 command or button isn’t here while v0.1 isn’t connected', async () => {
    expect(await say('/hue off')).toBe(
      "That command isn't in the new WidgetButler yet, and v0.1 isn't connected to it.",
    )
    await dispatch().callback(CHAT, press('hoff:3'), 'cb1', 'hoff:3', new AbortController().signal)
    expect(client.sent.at(-1)?.text).toBe(
      "That button isn't in the new WidgetButler yet, and v0.1 isn't connected to it.",
    )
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
      forwarder: null,
    }).message(CHAT, text('hi'), 'hi', new AbortController().signal)
    expect(client.sent.at(-1)?.text).toBe("⚠️ Something went wrong. The details are in core's log.")
  })

  it('names commands for the log without their text', () => {
    expect(commandName('/plan swap rice for quinoa')).toBe('/plan')
    expect(commandName('/Hue@WidgetBot off')).toBe('/hue')
    expect(commandName('lights off')).toBe('ask')
  })
})

describe('Plugin commands (ADR-0014)', () => {
  const manifest = (id: string, replaces?: { widget: string; actions: string[] }) =>
    defineManifest({
      id,
      name: id,
      version: '0.1.0',
      description: 'test',
      apiVersion: SDK_API_VERSION,
      ...(replaces === undefined ? {} : { replaces }),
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
      forwarder: null,
      commands: new PluginCommands(t.host, silentLogger()),
    })
    const signal = new AbortController().signal
    const say = async (s: string) => {
      await dispatch.message(CHAT, text(s), s, signal)
      return client.sent.at(-1)
    }
    const tap = async (data: string) => {
      await dispatch.callback(CHAT, press(data), 'cb', data, signal)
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
    expect(t.fakeAi.requests).toEqual([])
  })

  it('lets a plugin claim a whole plain message, and leaves the rest to the assistant', async () => {
    const { t, say } = await setup()
    expect((await say('  Ping '))?.text).toBe('<b>Echo:</b> pong')
    expect(t.fakeAi.requests).toEqual([])
    expect((await say('ping me at noon'))?.text).toBe('Fine.')
    expect(t.fakeAi.requests).toHaveLength(1)
  })

  it('lists plugin commands in /help', async () => {
    const { say } = await setup()
    expect((await say('/help'))?.text).toContain(
      '\n\n<b>Widgets</b>\n/echo — Repeats what you send it.',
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
    expect((await say('/broken long'))?.text).toBe(
      "⚠️ Something went wrong. The details are in core's log.",
    )
    expect((await say('/broken'))?.text).toBe(
      "⚠️ Something went wrong. The details are in core's log.",
    )
  })

  it('leaves the commands of a plugin in shadow mode to v0.1', async () => {
    const port = definePlugin({
      manifest: manifest('port', { widget: 'port', actions: ['port_get'] }),
      commands: [
        defineCommand({
          command: 'port',
          description: 'x',
          run: () => ({ text: 'from core' }),
          claim: () => '',
        }),
      ],
    })
    const { say } = await setup([port])
    expect((await say('/port'))?.text).toBe(
      "That command isn't in the new WidgetButler yet, and v0.1 isn't connected to it.",
    )
    expect((await say('hello'))?.text).toBe('Fine.')
    expect((await say('/help'))?.text).not.toContain('/port')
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
      state: 'off',
      reason: null,
      lastUpdateAt: null,
      lastErrorCode: null,
    })
  })

  it('cli: enables only with a token, and never the live bot while v0.1 may poll it', async () => {
    const config = testConfig(home)
    const core = await startCore(config, { stdout: false })
    await core.stop('prepared')
    await expect(setTelegramMode(config, 'on')).rejects.toThrow(
      /No "telegram\.dev-bot-token" bot token is stored/,
    )

    const again = await startCore(config, { stdout: false })
    await again.secrets.set('telegram.dev-bot-token', ['synthetic', 'bot', 'token'].join('-'))
    await again.secrets.set('telegram.bot-token', ['synthetic', 'live', 'token'].join('-'))
    await again.stop('prepared')
    const live = { ...config, telegramKey: 'live' as const, legacyRoot: home }
    await expect(setTelegramMode(live, 'on')).rejects.toThrow(
      // No hub answers in tests, and the legacy root has no config.json switching it off.
      /Telegram stays off: v0\.1’s hub isn’t answering/,
    )
    expect((await telegramStatus(live)).mode).toBe('off')

    expect(await setTelegramMode(config, 'on')).toEqual({
      mode: 'on',
      key: 'dev',
      tokenStored: true,
      chatSet: false,
      offset: 0,
    })
    expect((await setTelegramMode(config, 'off')).mode).toBe('off')
  })
})
