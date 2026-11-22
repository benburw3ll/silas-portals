// The Telegram door in dev (#199): a scripted terminal chat through core's real dispatcher, and
// the refusals that keep the dev doors off the real bot and the real data home.
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { startCore } from '../src/core.ts'
import {
  assertDevHome,
  devBotEnv,
  devBotName,
  devBotPreflight,
  devChatEnv,
  setupDevBot,
} from '../src/ops/dev-door.ts'
import { legacyDefaultHome } from '../src/ops/legacy-home.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import { TelegramNotConfigured } from '../src/telegram/client.ts'
import { createTelegramClient } from '../src/telegram/setup.ts'
import { TerminalChat, TerminalTelegramClient } from '../src/telegram/terminal.ts'
import { examplePlugin, tempHome } from './helpers.ts'

let root: string
let cleanup: () => Promise<void>
let fetchSpy: MockInstance<typeof fetch>
/** A stand-in %LOCALAPPDATA%, so the real data home is a folder this test owns. */
let localAppData: string

const chatConfig = (env: Record<string, string>, home: string) => devChatEnv(env, home).config

beforeEach(async () => {
  ;({ home: root, cleanup } = await tempHome())
  localAppData = join(root, 'local')
  await mkdir(localAppData)
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network in tests'))
})

afterEach(async () => {
  fetchSpy.mockRestore()
  await cleanup()
})

describe('terminal chat', () => {
  it('runs a plugin command, a button press and an alert, with no network', async () => {
    // The environment asks for the real bot and real AI: the terminal chat takes neither.
    const env = {
      LOCALAPPDATA: localAppData,
      SILAS_TELEGRAM_CLIENT: 'telegram',
      SILAS_TELEGRAM_KEY: 'live',
      SILAS_AI_CLIENT: 'anthropic',
      SILAS_AI_KEY: 'live',
    }
    const config = chatConfig(env, join(root, 'dev-home'))
    expect(config).toMatchObject({ telegramClient: 'fake', telegramKey: 'dev', aiClient: 'fake' })

    const lines: string[] = []
    const chat = await TerminalChat.start(config, {
      print: (l) => lines.push(l),
      core: { plugins: [examplePlugin] },
    })
    try {
      expect((await chat.core.telegram.view()).bot).toEqual({ key: 'dev', client: 'fake' })
      // The first run pairs the chat with /start, as the phone does.
      expect(lines.join('\n')).toMatch(/online ✅ This chat is now the only one I answer/)
      const said = async (line: string) => {
        const from = lines.length
        await chat.input(line)
        return lines.slice(from).join('\n')
      }
      const buttonOf = (out: string, label: string) =>
        new RegExp(`\\[(\\d+)\\] ${label} `).exec(out)?.[1] ?? 'none'

      // A plugin command, and its button pressed by number.
      const echo = await said('/echo hi')
      expect(echo).toContain('◂ Echo: hi')
      expect(echo).toContain('Ping (wb:/echo ping)')
      expect(await said(`:p ${buttonOf(echo, 'Ping')}`)).toContain('◂ Echo: ping')

      // An alert raised by an action, and its button: the alert is edited, as on the phone.
      const alert = await said(':action example.nudge {"key":"plants"}')
      expect(alert).toContain('◂ 🔔 Reminder "plants"')
      expect(alert).toContain('→ {"status":"sent"}')
      expect(await said(`:p ${buttonOf(alert, 'Done')}`)).toContain(
        '◂ ✎ (edited) ✅ Reminder "plants" done.',
      )

      // Plain words take the turn lane, answered by the fake AI.
      expect(await said('hello')).toContain('◂ This is a fake reply.')
      // A photo shows as one line.
      await chat.client.sendPhoto({
        chat_id: 1,
        photo: { mediaType: 'image/png', data: new Uint8Array(2048) },
        caption: 'A chart',
      })
      expect(lines.at(-1)).toBe('◂ [photo: PNG, 2.0 KB] A chart')
      // An album shows as a line per photo, in order, each with its caption (#1035).
      await chat.client.sendMediaGroup({
        chat_id: 1,
        photos: [
          { photo: { mediaType: 'image/jpeg', data: new Uint8Array(1024) }, caption: 'Kettle A' },
          { photo: { mediaType: 'image/png', data: new Uint8Array(512) }, caption: '' },
        ],
      })
      expect(lines.slice(-2)).toEqual([
        '◂ [photo 1/2: JPEG, 1.0 KB] Kettle A',
        '◂ [photo 2/2: PNG, 0.5 KB]',
      ])
    } finally {
      await chat.stop()
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('shows the buttons an edit puts on a message, so they can be pressed (#290)', async () => {
    const lines: string[] = []
    const client = new TerminalTelegramClient((l) => lines.push(l))
    const keyboard = (text: string, data: string) => ({
      inline_keyboard: [[{ text, callback_data: data }]],
    })
    const sent = await client.sendMessage({
      chat_id: 1,
      text: 'Your rules',
      reply_markup: keyboard('Off', 'wb:rule:r1:off'),
    })
    await client.editMessage(
      {
        chat_id: 1,
        message_id: sent.message_id,
        text: 'Your rules, switched',
        reply_markup: keyboard('On', 'wb:rule:r1:on'),
      },
      false,
    )
    expect(lines.at(-1)).toBe('◂ ✎ (edited) Your rules, switched\n  [2] On (wb:rule:r1:on)')
    expect(client.button(1)).toBeUndefined()
    expect(client.button(2)?.data).toBe('wb:rule:r1:on')
  })

  it('refuses the real data home, and anything inside it', () => {
    const real = join(localAppData, 'SilasPortals')
    const homes = [
      real,
      join(localAppData, 'silasportals'),
      `${real}/`,
      `${join(real, 'x')}/..`,
      join(real, 'dev'),
      legacyDefaultHome(real, localAppData) ?? 'no old home',
    ]
    for (const home of homes) {
      expect(() =>
        chatConfig({ LOCALAPPDATA: localAppData, SILAS_HOME: home }, join(root, 'dev-home')),
      ).toThrow(/is the real data home/)
    }
    // With LOCALAPPDATA unset, the user's own AppData\Local still counts.
    const user = join(root, 'user')
    const fallback = join(user, 'AppData', 'Local', 'SilasPortals')
    expect(() => {
      assertDevHome(fallback, null, user)
    }).toThrow(/is the real data home/)
    const beside = join(localAppData, 'SilasPortals-dev')
    expect(chatConfig({ LOCALAPPDATA: localAppData, SILAS_HOME: beside }, '').home).toBe(beside)
    // A cli command through the chat gets the dev home and its file key, never the defaults.
    expect(devChatEnv({}, beside).env).toMatchObject({
      SILAS_HOME: beside,
      SILAS_KEY_PROVIDER: 'file',
      SILAS_TELEGRAM_CLIENT: 'fake',
    })
  })
})

describe('dev-bot mode', () => {
  it('runs only the dev bot, never on the real data home', () => {
    const shared = join(root, 'dev-bot-home')
    expect(() => devBotEnv({ SILAS_TELEGRAM_KEY: 'live' }, shared)).toThrow(/only the dev bot/)
    expect(() =>
      devBotEnv(
        { LOCALAPPDATA: localAppData, SILAS_HOME: join(localAppData, 'SilasPortals') },
        shared,
      ),
    ).toThrow(/is the real data home/)

    const { env, config } = devBotEnv({ LOCALAPPDATA: localAppData }, shared)
    expect(env).toMatchObject({
      SILAS_HOME: shared,
      SILAS_TELEGRAM_CLIENT: 'telegram',
      SILAS_TELEGRAM_KEY: 'dev',
      SILAS_AI_CLIENT: 'fake',
      SILAS_KEY_PROVIDER: 'file',
    })
    expect(config).toMatchObject({ home: shared, telegramClient: 'telegram', telegramKey: 'dev' })
    expect(devBotEnv({}, shared, { realAi: true }).env).toMatchObject({
      SILAS_AI_CLIENT: 'anthropic',
      SILAS_AI_KEY: 'dev',
    })
  })

  it("refuses to start without the dev bot's own token, even with the real bot's stored", async () => {
    const { config } = devBotEnv({}, join(root, 'dev-bot-home'))
    await expect(devBotPreflight(config)).rejects.toThrow(/isn't set up yet/)

    // A home with only the real bot's token: the dev bot never falls back to it.
    const core = await startCore(
      { ...config, telegramClient: 'fake' },
      { stdout: false, plugins: [examplePlugin] },
    )
    await core.secrets.set('telegram.bot-token', 'live-token-for-the-test')
    const client = createTelegramClient(config, core.secrets, new Scrubber())
    await expect(client.getMe(AbortSignal.timeout(1000))).rejects.toThrow(TelegramNotConfigured)
    await core.stop('test')
    await expect(devBotPreflight(config)).rejects.toThrow(/No dev bot token/)

    await setupDevBot(config, 'dev-token-for-the-test\n', { plugins: [examplePlugin] })
    await expect(devBotPreflight(config)).resolves.toEqual({ chatSet: false })
    expect(fetchSpy).not.toHaveBeenCalled()

    // Its name comes from the dev bot's own token, so a real bot's token shows at once.
    fetchSpy.mockResolvedValue(Response.json({ ok: true, result: { username: 'dev_test_bot' } }))
    await expect(devBotName(config)).resolves.toBe('@dev_test_bot')
    expect(fetchSpy.mock.calls[0]?.[0]).toMatch(/\/botdev-token-for-the-test\/getMe$/)
    fetchSpy.mockResolvedValue(Response.json({ ok: false, error_code: 401 }, { status: 401 }))
    await expect(devBotName(config)).rejects.toThrow(/Telegram refused the dev bot's token/)
  })
})
