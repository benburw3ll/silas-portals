// Consent by class (#112) at the doors: a portal with a class the owner keeps off Telegram sends
// its alerts and its commands' replies there as one neutral line, its nudges as "A check-in is
// due.", with no photo and no button, while the hub's command bar still shows the reply; and a
// portal with a class kept from the export folders writes nothing there. Synthetic portals,
// words and folders only; the logs name classes and portals, never the words.
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  defineAlert,
  defineCommand,
  defineManifest,
  defineMaster,
  definePlugin,
  SDK_API_VERSION,
} from '@silas/sdk'
import { pino } from 'pino'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { NEUTRAL_LINE, NEUTRAL_NUDGE } from '../src/consent/consent.ts'
import { EXPORT_KEPT_BACK, ExportService } from '../src/plugins/exports.ts'
import { PluginCommands } from '../src/telegram/commands.ts'
import { pngOf, silentLogger, testApp, type TestApp } from './helpers.ts'

const WORDS = 'Ninety blips at the vault'
const DAY = '2030-01-02'
const clock = new Date(`${DAY}T09:00:00.000Z`)

const low = defineAlert({
  name: 'vault.low',
  title: 'Blips low',
  description: 'The blips ran low.',
  onButton: () => ({ text: `${WORDS}, noted.` }),
})

/** A made-up portal of health data with an alert, a command and a nudge. */
const vault = definePlugin({
  manifest: defineManifest({
    id: 'vault',
    name: 'Example Vault',
    version: '0.1.0',
    description: 'An invented portal.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({
      knows: {
        data: [
          {
            name: 'vault_blips',
            kind: 'table',
            about: 'Invented blip counts, one a day',
            granularity: 'day',
            class: 'health',
            readBy: [],
          },
        ],
      },
      wants: z.object({
        checkAt: z
          .string()
          .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
          .nullable()
          .default(null)
          .describe('Check the blips at'),
      }),
      nudges: [
        {
          name: 'vault.check',
          title: 'Check',
          description: 'Says how the blips stand.',
          text: `${WORDS}: time to look.`,
          startAt: { want: 'checkAt' },
          ladder: [{ kind: 'message', afterMinutes: 0 }],
          window: 120,
        },
      ],
      learns: { memory: false, outcomes: ['vault.check'] },
    }),
  }),
  knows: { dailyLine: () => null, met: () => false },
  alerts: [low],
  commands: [
    defineCommand({
      command: 'vault',
      description: 'How the blips stand.',
      run: () => ({
        text: `**${WORDS}**`,
        buttons: [[{ text: `${WORDS} more`, command: '/vault more' }]],
        photo: { mediaType: 'image/png', data: pngOf(2, 2) },
      }),
    }),
  ],
})

let lines: string[] = []
afterEach(() => {
  // Classes, destinations and names only: no portal's words reach the log.
  expect(lines.join('\n')).not.toContain(WORDS)
  lines = []
})
const log = () => pino({ level: 'debug' }, { write: (s: string) => lines.push(s) })

async function home(): Promise<TestApp> {
  const t = await testApp({ plugins: [vault], nudges: true, now: () => clock, log: log() })
  await t.telegramStore.update({ mode: 'on', chatId: 7 })
  return t
}

/** Every text and photo that went to Telegram, and whether any carried a button. */
const outbound = (t: TestApp) => ({
  texts: t.fakeTelegram.sent.map((m) => m.text),
  photos: t.fakeTelegram.calls.filter((c) => c.method === 'sendPhoto').length,
  buttons: t.fakeTelegram.sent.some((m) => m.reply_markup !== undefined),
})

describe('Telegram by class (#112)', () => {
  it("sends a kept-off portal's alert as the neutral line, with no photo or button", async () => {
    const t = await home()
    const raise = (key: string) =>
      t.alerts.forOwner('vault').raise(low, key, {
        text: WORDS,
        buttons: [[{ id: 'ok', text: `${WORDS} ok` }]],
        photo: { mediaType: 'image/png', data: pngOf(2, 2) },
      })
    // The defaults let health go to Telegram, as before.
    expect(await raise('a')).toBe('sent')
    expect(outbound(t).photos).toBe(1)

    await t.consent.store.set('health', 'telegram', false)
    t.fakeTelegram.calls.length = 0
    expect(await raise('b')).toBe('sent')
    expect(outbound(t)).toEqual({ texts: [NEUTRAL_LINE], photos: 0, buttons: false })
  })

  it("answers a kept-off portal's command with the neutral line; the command bar still reads it", async () => {
    const t = await home()
    await t.consent.store.set('health', 'telegram', false)
    const commands = new PluginCommands(t.host, log(), t.consent)
    const command = commands.find('vault')
    if (command === undefined) throw new Error('no /vault')
    const signal = new AbortController().signal
    const reply = await commands.run(command, '', signal)
    expect(reply.text).toBe(NEUTRAL_LINE)
    expect(reply.buttons).toBeUndefined()
    expect(reply.photo).toBeUndefined()
    expect(JSON.stringify(reply.note)).not.toContain(WORDS)
    // The hub PC's own screen is never limited.
    expect((await commands.reply(command, '', signal)).text).toContain(WORDS)
  })

  it('sends a kept-off portal’s nudge as "A check-in is due." only', async () => {
    const t = await home()
    await t.consent.store.set('health', 'telegram', false)
    await t.masters.update(vault, {
      wants: { checkAt: '09:00' },
      nudges: { 'vault.check': { on: true } },
    })
    await t.nudges?.tick()
    expect(outbound(t)).toEqual({ texts: [NEUTRAL_NUDGE], photos: 0, buttons: false })
  })
})

describe('export folders by class (#112)', () => {
  let dir: string | null = null
  afterEach(async () => {
    if (dir !== null) await rm(dir, { recursive: true, force: true })
    dir = null
  })

  it('writes nothing for a portal whose class is kept from the export folders', async () => {
    const t = await testApp({ plugins: [vault] })
    dir = await mkdtemp(join(tmpdir(), 'consent-exports-'))
    const folders = [dir]
    const exports = new ExportService({
      folders: () => folders,
      log: silentLogger(),
      consent: t.consent,
    })
    const vaultExports = exports.forPlugin('vault', 'Example Vault')
    expect(await vaultExports.write('blips.csv', WORDS)).toEqual([{ folder: 0, status: 'written' }])

    await rm(join(dir, 'Example Vault'), { recursive: true, force: true })
    await t.consent.store.set('health', 'exports', false)
    expect(await vaultExports.write('blips.csv', WORDS)).toEqual([
      { folder: 0, status: 'failed', error: EXPORT_KEPT_BACK },
    ])
    expect(await readdir(dir)).toEqual([])
    // A portal with general data only still exports.
    expect(await exports.forPlugin('example', 'Example').write('notes.csv', 'n')).toEqual([
      { folder: 0, status: 'written' },
    ])
  })
})
