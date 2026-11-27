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
import { NEUTRAL_LINE, NEUTRAL_NUDGE, NEUTRAL_PROPOSAL } from '../src/consent/consent.ts'
import { EXPORT_KEPT_BACK, ExportService } from '../src/plugins/exports.ts'
import { PluginCommands } from '../src/telegram/commands.ts'
import { DAY_KEPT, TelegramDispatch } from '../src/telegram/dispatch.ts'
import { ProposalTelegram } from '../src/telegram/proposals.ts'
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

/** A made-up portal with a daily line, its data of `cls`. */
const liner = (id: string, cls: 'health' | 'general', line: string) =>
  definePlugin({
    manifest: defineManifest({
      id,
      name: `Example ${id[0]?.toUpperCase() ?? ''}${id.slice(1)}`,
      version: '0.1.0',
      description: 'An invented portal.',
      apiVersion: SDK_API_VERSION,
      master: defineMaster({
        knows: {
          data: [
            {
              name: `${id}_rows`,
              kind: 'table',
              about: 'Invented rows',
              granularity: 'day',
              class: cls,
              readBy: [],
            },
          ],
        },
      }),
    }),
    knows: { dailyLine: () => line },
  })
const diary = liner('diary', 'health', `${WORDS}.`)
const lamps = liner('lamps', 'general', 'Lamps glowed.')

let lines: string[] = []
afterEach(() => {
  // Classes, destinations and names only: no portal's words reach the log.
  expect(lines.join('\n')).not.toContain(WORDS)
  lines = []
})
const log = () => pino({ level: 'debug' }, { write: (s: string) => lines.push(s) })

async function home(now = () => clock): Promise<TestApp> {
  const t = await testApp({ plugins: [vault], nudges: true, now, log: log() })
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

  it("retries a kept-off portal's alert by the grid as it stands at the retry", async () => {
    let at = clock
    const t = await home(() => at)
    t.fakeTelegram.fail('sendMessage', 503, 'Service Unavailable')
    const raised = await t.alerts.forOwner('vault').raise(low, 'r', {
      text: WORDS,
      buttons: [[{ id: 'ok', text: `${WORDS} ok` }]],
    })
    expect(raised).toBe('failed')
    await t.consent.store.set('health', 'telegram', false)
    at = new Date(clock.getTime() + 60_000)
    await t.alerts.tick()
    expect(t.fakeTelegram.delivered.map((m) => m.text)).toEqual([NEUTRAL_LINE])
    expect(t.fakeTelegram.delivered[0]?.reply_markup).toBeUndefined()
  })

  it('shows a kept-off portal’s line on /day as kept in the hub', async () => {
    const t = await testApp({ plugins: [diary, lamps] })
    await t.consent.store.set('health', 'telegram', false)
    const dispatch = new TelegramDispatch({
      client: t.fakeTelegram,
      assistant: t.assistant,
      log: silentLogger(),
      daily: t.daily,
    })
    await dispatch.message(7, '/day', AbortSignal.timeout(5_000))
    const shown = t.fakeTelegram.sent.at(-1)?.text ?? ''
    expect(shown).toContain('• <b>Example Lamps</b>: Lamps glowed.')
    expect(shown).toContain(`• <b>Example Diary</b>: ${DAY_KEPT}`)
    expect(shown).not.toContain(WORDS)
  })

  it('notes an alert and a command reply as the neutral line when their class is kept from the AI', async () => {
    const t = await home()
    await t.consent.store.set('health', 'ai', false)
    // Telegram still gets the words: only what the model reads later is kept back.
    expect(await t.alerts.forOwner('vault').raise(low, 'n', { text: WORDS })).toBe('sent')
    expect(t.fakeTelegram.sent.map((m) => m.text)).toEqual([WORDS])
    const commands = new PluginCommands(t.host, log(), t.consent)
    const command = commands.find('vault')
    if (command === undefined) throw new Error('no /vault')
    const reply = await commands.run(command, '', new AbortController().signal)
    expect(reply.text).toContain(WORDS)
    expect(reply.note).toMatchObject({ text: NEUTRAL_LINE, buttons: [], photo: false })

    await t.assistant.ask('telegram', '7', 'what came in?', new AbortController().signal)
    const told = JSON.stringify(t.fakeAi.requests.map((r) => r.messages))
    expect(told).toContain(NEUTRAL_LINE)
    expect(told).not.toContain(WORDS)
  })

  it('sends a proposal of a class kept off Telegram as one neutral line, also on /proposals', async () => {
    const t = await home()
    await t.consent.store.set('health', 'telegram', false)
    const fact = (portal: string, sensitivity?: 'health') => ({
      kind: 'memory',
      portal,
      from: 'silas',
      title: `Keep: ${WORDS}`,
      why: 'Said twice.',
      payload: { text: `${WORDS}.`, portal, ...(sensitivity === undefined ? {} : { sensitivity }) },
    })
    await t.proposals.propose(fact('general', 'health'), 'silas')
    expect(outbound(t)).toEqual({ texts: [NEUTRAL_PROPOSAL], photos: 0, buttons: false })
    // A fact filed under a health portal takes its default class; a general one goes as written.
    await t.proposals.propose(fact('vault'), 'silas')
    await t.proposals.propose(fact('general'), 'silas')
    expect(outbound(t).texts.slice(1, 2)).toEqual([NEUTRAL_PROPOSAL])
    expect(outbound(t).texts[2]).toContain(WORDS)

    const inbox = new ProposalTelegram({
      proposals: t.proposals,
      client: t.fakeTelegram,
      owner: () => Promise.resolve(7),
      log: log(),
      consent: t.consent,
    })
    const listed = (await inbox.list()).map((r) => r.text)
    expect(listed.filter((s) => s === NEUTRAL_PROPOSAL)).toHaveLength(2)
    expect(listed.filter((s) => s.includes(WORDS))).toHaveLength(1)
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
