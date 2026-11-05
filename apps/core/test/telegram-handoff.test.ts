import { defineCommand, defineManifest, definePlugin, SDK_API_VERSION } from '@widgetbutler/sdk'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startCore } from '../src/core.ts'
import { LegacyBridge } from '../src/legacy/bridge.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import type { TgUpdate } from '../src/telegram/client.ts'
import { PluginCommands } from '../src/telegram/commands.ts'
import { TelegramDispatch } from '../src/telegram/dispatch.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import {
  legacyButtonCommand,
  legacyHelp,
  LegacyTelegramForwarder,
} from '../src/telegram/forward.ts'
import { importTelegramState } from '../src/telegram/import-legacy.ts'
import { telegramInterlock } from '../src/telegram/interlock.ts'
import { TelegramStore } from '../src/telegram/store.ts'
import { setTelegramMode } from '../src/ops/telegram.ts'
import { fakeHub, type FakeHub } from './fake-hub.ts'
import {
  randomToken,
  silentLogger,
  tempHome,
  testApp,
  testConfig,
  type TestApp,
} from './helpers.ts'

const CHAT = 4242
let next = 500
const text = (t: string): TgUpdate => ({
  update_id: next++,
  message: { message_id: next, chat: { id: CHAT, type: 'private' }, text: t },
})
const press = (data: string): TgUpdate => ({
  update_id: next++,
  callback_query: {
    id: `cb${String(next)}`,
    data,
    message: { message_id: 1, chat: { id: CHAT, type: 'private' } },
  },
})

let root: string
let cleanup: () => Promise<void>
let hub: FakeHub
let token: string
beforeEach(async () => {
  ;({ home: root, cleanup } = await tempHome())
  token = randomToken()
  await mkdir(join(root, 'secrets'))
  await mkdir(join(root, 'data', 'hub'), { recursive: true })
  await writeFile(join(root, 'secrets', 'hub-tokens.json'), JSON.stringify({ cli: token }))
  hub = await fakeHub(token)
})
afterEach(async () => {
  await hub.close()
  await cleanup()
})

const bridgeTo = (url: string, scrubber = new Scrubber()) =>
  new LegacyBridge({ legacyRoot: root, hubUrl: url, log: silentLogger(), scrubber })

function dispatchFor(t: TestApp, client: FakeTelegramClient, bridge: LegacyBridge) {
  return new TelegramDispatch({
    client,
    assistant: t.assistant,
    log: silentLogger(),
    forwarder: new LegacyTelegramForwarder(bridge, silentLogger()),
    moreHelp: legacyHelp,
  })
}

describe('the hand-off to v0.1', () => {
  it('hands v0.1’s commands and buttons over once, unchanged, and answers each press once', async () => {
    const t = await testApp()
    const client = new FakeTelegramClient()
    const d = dispatchFor(t, client, bridgeTo(hub.url))
    const signal = new AbortController().signal
    const command = text('/hue off')
    const button = press('hoff:3')
    await d.message(CHAT, command, '/hue off', signal)
    await d.callback(CHAT, button, button.callback_query?.id ?? '', 'hoff:3', signal)
    expect(hub.updates).toEqual([command, button])
    // v0.1 replies itself; core sends nothing, and answers the press once.
    expect(client.sent).toEqual([])
    expect(client.calls.filter((c) => c.method === 'answerCallbackQuery')).toEqual([
      { method: 'answerCallbackQuery', id: button.callback_query?.id },
    ])
  })

  it('keeps its own commands and wb: buttons, and lists v0.1’s in /help', async () => {
    const t = await testApp()
    const client = new FakeTelegramClient()
    const d = dispatchFor(t, client, bridgeTo(hub.url))
    const signal = new AbortController().signal
    await d.message(CHAT, text('/reset'), '/reset', signal)
    await d.callback(CHAT, press('wb:/rules'), 'cb', 'wb:/rules', signal)
    await d.message(CHAT, text('/help'), '/help', signal)
    expect(hub.updates).toEqual([])
    const help = client.sent.at(-1)
    expect(help?.text).toContain('<b>Still in v0.1</b>\n/status — which widgets are running')
    expect(help?.reply_markup?.inline_keyboard[0]?.[0]).toEqual({
      text: 'Status',
      callback_data: 'cmd:/status',
    })
  })

  it('leaves a cut-over plugin’s command out of v0.1’s /help, and points its button at core', () => {
    const before = legacyHelp()
    expect(before.text).toContain('/meal — today’s meal checklist')
    const after = legacyHelp((command) => command === 'meal')
    expect(after.text).not.toContain('/meal')
    expect(after.text).toContain('/hue on|off')
    expect(after.buttons?.[1]).toEqual([
      { text: 'Usage', callback_data: 'cmd:/usage' },
      { text: 'Meals', callback_data: 'wb:/meal' },
      { text: 'Hue', callback_data: 'cmd:/hue' },
    ])
  })

  it('points v0.1’s Ring button at core once a plugin answers /ring there', () => {
    expect(legacyHelp().buttons?.[0]?.[1]).toEqual({
      text: 'Ring snap',
      callback_data: 'ring:snap',
    })
    const after = legacyHelp((command) => command === 'ring')
    expect(after.text).not.toContain('/ring')
    expect(after.buttons?.[0]).toEqual([
      { text: 'Status', callback_data: 'cmd:/status' },
      { text: 'Ring snap', callback_data: 'wb:/ring snap' },
    ])
    const ring = (command: string) => command === 'ring'
    expect(legacyButtonCommand('ring:snap', ring)).toBe('/ring snap')
    expect(legacyButtonCommand('ring:snapf', ring)).toBe('/ring snap new')
    expect(legacyButtonCommand('ring:events', ring)).toBe('/ring events')
    expect(legacyButtonCommand('cmd:/meal', (c) => c === 'meal')).toBe('/meal')
    expect(legacyButtonCommand('ring:snap', () => false)).toBeNull()
    expect(legacyButtonCommand('hoff:3', () => true)).toBeNull()
    expect(legacyButtonCommand('constructor', () => true)).toBeNull()
  })

  it('runs v0.1’s Ring buttons as core’s /ring in write mode, and hands them to v0.1 in shadow', async () => {
    const ringPlugin = (shadow: boolean) =>
      definePlugin({
        manifest: defineManifest({
          id: 'ring',
          name: 'Doorbell',
          version: '0.1.0',
          description: 'A test doorbell.',
          apiVersion: SDK_API_VERSION,
          ...(shadow ? { replaces: { widget: 'ring', actions: ['ring_events'] } } : {}),
        }),
        commands: [
          defineCommand({
            command: 'ring',
            description: 'x',
            run: (arg) => ({ text: `ring ${arg}` }),
          }),
        ],
      })
    const signal = new AbortController().signal
    for (const shadow of [false, true]) {
      const t = await testApp({ plugins: [ringPlugin(shadow)] })
      const client = new FakeTelegramClient()
      const commands = new PluginCommands(t.host, silentLogger())
      const d = new TelegramDispatch({
        client,
        assistant: t.assistant,
        log: silentLogger(),
        forwarder: new LegacyTelegramForwarder(bridgeTo(hub.url), silentLogger()),
        commands,
        legacyButton: (data) =>
          legacyButtonCommand(data, (command) => commands.find(command) !== undefined),
      })
      hub.updates.length = 0
      const pressed = ['ring:snap', 'ring:snapf', 'ring:events'].map(press)
      for (const p of pressed) {
        await d.callback(CHAT, p, p.callback_query?.id ?? '', p.callback_query?.data ?? '', signal)
      }
      if (shadow) {
        expect(hub.updates).toEqual(pressed)
        expect(client.sent).toEqual([])
      } else {
        expect(hub.updates).toEqual([])
        expect(client.sent.map((m) => m.text)).toEqual([
          'ring snap',
          'ring snap new',
          'ring events',
        ])
      }
    }
  })

  it('says so when v0.1 isn’t answering, or takes the update as another chat’s', async () => {
    const t = await testApp()
    const client = new FakeTelegramClient()
    const signal = new AbortController().signal
    await dispatchFor(t, client, bridgeTo('http://127.0.0.1:9')).message(
      CHAT,
      text('/status'),
      '/status',
      signal,
    )
    expect(client.sent.at(-1)?.text).toBe("⚠️ v0.1 isn't answering, so that can't run right now.")
    hub.takesUpdates = false
    await dispatchFor(t, client, bridgeTo(hub.url)).message(
      CHAT,
      text('/status'),
      '/status',
      signal,
    )
    expect(client.sent.at(-1)?.text).toBe("⚠️ v0.1 didn't take that: it answers another chat.")
  })
})

describe('the poller interlock', () => {
  const live = () => ({ telegramKey: 'live' as const, legacyRoot: root, legacyHubUrl: hub.url })

  it('lets core poll a dev bot, or the live bot without v0.1', async () => {
    expect(await telegramInterlock({ ...live(), telegramKey: 'dev' })).toBeNull()
    expect(await telegramInterlock({ ...live(), legacyRoot: null })).toBeNull()
  })

  it('asks v0.1’s hub whether its poller is off', async () => {
    expect(await telegramInterlock(live())).toMatch(/v0\.1’s hub is polling the live bot/)
    hub.telegramPoller = undefined
    expect(await telegramInterlock(live())).toMatch(/doesn’t report its poller/)
    hub.telegramPoller = false
    expect(await telegramInterlock(live())).toBeNull()
  })

  it('reads v0.1’s config.json while its hub is down', async () => {
    const down = { ...live(), legacyHubUrl: 'http://127.0.0.1:9' }
    expect(await telegramInterlock(down)).toMatch(/isn’t answering/)
    const file = join(root, 'data', 'hub', 'config.json')
    await writeFile(file, JSON.stringify({ chatId: CHAT, poller: true }))
    expect(await telegramInterlock(down)).toMatch(/isn’t answering/)
    await writeFile(file, '﻿' + JSON.stringify({ chatId: CHAT, poller: false }))
    expect(await telegramInterlock(down)).toBeNull()
  })

  it('keeps a core on the live bot from polling while v0.1 polls, and lets it once v0.1 stops', async () => {
    const config = testConfig(join(root, 'home'), {
      legacyRoot: root,
      legacyHubUrl: hub.url,
      telegramKey: 'live',
    })
    const first = await startCore(config, { stdout: false, plugins: [] })
    await first.secrets.set('telegram.bot-token', ['synthetic', 'live', 'token'].join('-'))
    await first.stop('prepared')
    await expect(setTelegramMode(config, 'on')).rejects.toThrow(
      /Telegram stays off: v0\.1’s hub is polling/,
    )

    // Switched on anyway (by hand), core still won't poll at start while v0.1 does.
    const client = new FakeTelegramClient()
    const blocked = await startCore(config, { stdout: false, plugins: [], telegramClient: client })
    await new TelegramStore(blocked.db).update({ mode: 'on' })
    await blocked.stop('restart')
    const again = await startCore(config, { stdout: false, plugins: [], telegramClient: client })
    expect(again.telegram.status()).toMatchObject({ state: 'blocked' })
    expect(client.calls).toEqual([])
    await again.stop('test')

    hub.telegramPoller = false
    expect((await setTelegramMode(config, 'on')).mode).toBe('on')
    const polling = await startCore(config, { stdout: false, plugins: [], telegramClient: client })
    await vi.waitFor(() => {
      expect(client.calls[0]?.method).toBe('getUpdates')
    })
    expect(polling.telegram.status().state).toBe('polling')
    await polling.stop('test')
  })
})

describe('in a running core', () => {
  it('hands updates over with the hub’s token and never logs it', async () => {
    const config = testConfig(join(root, 'home'), {
      legacyRoot: root,
      legacyHubUrl: hub.url,
      logLevel: 'debug',
    })
    const client = new FakeTelegramClient()
    const core = await startCore(config, { stdout: false, plugins: [], telegramClient: client })
    await new TelegramStore(core.db).update({ mode: 'on', chatId: CHAT })
    await core.stop('restart')
    const running = await startCore(config, { stdout: false, plugins: [], telegramClient: client })
    await running.bridge?.refresh()
    const update = text('/meal')
    client.push(update)
    await vi.waitFor(() => {
      expect(hub.updates).toEqual([update])
    })
    expect(hub.calls).toEqual([])
    await running.stop('test')
    const log = await readFile(join(root, 'home', 'logs', 'core.log'), 'utf8')
    expect(log).toContain('"command":"/meal"')
    expect(log).not.toContain(token)
  })
})

describe('importTelegramState', () => {
  it('copies v0.1’s chat and offset, and a second run changes nothing', async () => {
    const t = await testApp()
    const store = new TelegramStore(t.db)
    expect(await importTelegramState(store, root)).toBe('missing')
    await writeFile(join(root, 'data', 'hub', 'config.json'), '{ broken')
    expect(await importTelegramState(store, root)).toBe('invalid')
    await writeFile(
      join(root, 'data', 'hub', 'config.json'),
      JSON.stringify({ chatId: CHAT, offset: 900, asks: { date: '2026-11-03', n: 2 } }),
    )
    expect(await importTelegramState(store, root)).toBe('imported')
    const once = await store.get()
    expect(once).toEqual({ mode: 'off', chatId: CHAT, offset: 900 })
    await importTelegramState(store, root)
    expect(await store.get()).toEqual(once)
    // The offset never goes backwards.
    await store.update({ offset: 950 })
    await importTelegramState(store, root)
    expect((await store.get()).offset).toBe(950)
  })
})
