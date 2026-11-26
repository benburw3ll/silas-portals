// Alerts (ADR-0015): raised by plugins, sent over core's Telegram bot, held back by key, and
// answered by the plugin when a button is pressed. Everything runs against the fake Telegram.
import {
  ActionError,
  defineAction,
  defineAlert,
  defineManifest,
  definePlugin,
  implement,
  SDK_API_VERSION,
  type AlertButton,
  type AlertDef,
  type AlertMessage,
  type PluginDef,
} from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { pino } from 'pino'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { ringPlugin } from '../../../plugins/ring/server/index.ts'
import { AlertService } from '../src/alerts/service.ts'
import {
  listAlerts,
  parseAlertSettings,
  parseOption,
  setAlert,
  setDelivery,
} from '../src/ops/alerts.ts'
import { startCore } from '../src/core.ts'
import { TelegramUnreachable, type TgMessage, type TgUpdate } from '../src/telegram/client.ts'
import { examplePlugin, tempHome, testApp, testConfig, type TestApp } from './helpers.ts'

const CHAT = 4242
const T0 = new Date('2026-03-01T12:00:00.000Z')

const LampOptions = z.object({
  hours: z.number().min(0).max(24).default(3),
  loud: z.boolean().default(true),
})

const lamp: AlertDef<typeof LampOptions> = defineAlert({
  name: 'test.lamp',
  title: 'Lamp left on',
  description: 'A lamp has been on too long.',
  options: LampOptions,
  cooldownMs: 5 * 60_000,
  onButton: ({ key, button }) => {
    if (button === 'off') return { text: `✅ ${key} off.`, resolve: true }
    if (button === 'keep') return { text: 'Keeping it on.', mute: true }
    if (button === 'snooze') return { text: '⏰ Later.', snoozeMinutes: 60 }
    if (button === 'refuse') throw new ActionError('bridge_down', 'The <bridge> is down.')
    if (button === 'slow') return new Promise(() => undefined)
    throw new Error('a bug')
  },
  buttonTimeoutMs: 200,
})

const buttons: AlertButton[][] = [
  [
    { text: 'Turn off', id: 'off' },
    { text: 'Snooze', id: 'snooze' },
  ],
  [{ text: 'Keep', id: 'keep' }],
]

const raise = defineAction({
  name: 'test.raise',
  description: 'Raises or resolves the lamp alert.',
  input: z.object({
    key: z.string(),
    resolve: z.boolean().default(false),
    text: z.string().optional(),
    photo: z.boolean().default(false),
  }),
  output: z.object({ status: z.string() }),
})

function testPlugin(opts: { alerts?: AlertDef[] } = {}): PluginDef {
  return definePlugin({
    manifest: defineManifest({
      id: 'test',
      name: 'Test',
      version: '0.0.0',
      description: 'Alerts under test.',
      apiVersion: SDK_API_VERSION,
    }),
    actions: [
      implement(raise, async ({ key, resolve, text, photo }, ctx) => {
        if (resolve) {
          const done = await ctx.alerts.resolve(
            lamp,
            key,
            text === undefined ? undefined : { text },
          )
          return { status: done ? 'resolved' : 'none' }
        }
        const message: AlertMessage = {
          text: text ?? `💡 **${key}** has been on for 3h 5m. Turn it off?`,
          buttons,
          ...(photo ? { photo: { mediaType: 'image/jpeg', data: new Uint8Array([1, 2, 3]) } } : {}),
        }
        return { status: await ctx.alerts.raise(lamp, key, message) }
      }),
    ],
    alerts: opts.alerts ?? [lamp],
  })
}

let clock = T0
const now = () => clock

async function app(opts: { telegram?: boolean } = {}): Promise<TestApp> {
  clock = T0
  const t = await testApp({ plugins: [testPlugin()], now })
  if (opts.telegram !== false) await t.telegramStore.update({ mode: 'on', chatId: CHAT })
  return t
}

const call = async (t: TestApp, input: Record<string, unknown>) => {
  const out = await t.host.call('test.raise', input)
  if (!out.ok) throw new Error(`test.raise failed: ${out.error}`)
  return (out.output as { status: string }).status
}

const msg = (id: number, photo = false): TgMessage => ({
  message_id: id,
  chat: { id: CHAT, type: 'private' },
  ...(photo ? { photo: [] } : {}),
})

const press = (t: TestApp, data: string, message: TgMessage | null = msg(7)) =>
  t.alerts.press(CHAT, message ?? undefined, data, new AbortController().signal)

const edits = (t: TestApp) =>
  t.fakeTelegram.calls.flatMap((c) => (c.method === 'editMessage' ? [c] : []))

describe('raising an alert', () => {
  it('sends it once per key with its buttons, until a button or a resolve', async () => {
    const t = await app()
    expect(await call(t, { key: 'kitchen' })).toBe('sent')
    expect(await call(t, { key: 'kitchen' })).toBe('open')
    expect(await call(t, { key: 'hall' })).toBe('sent')
    expect(t.fakeTelegram.sent).toHaveLength(2)
    const [first] = t.fakeTelegram.sent
    expect(first).toMatchObject({
      chat_id: CHAT,
      parse_mode: 'HTML',
      text: '💡 <b>kitchen</b> has been on for 3h 5m. Turn it off?',
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Turn off', callback_data: 'wa:1:off' },
            { text: 'Snooze', callback_data: 'wa:1:snooze' },
          ],
          [{ text: 'Keep', callback_data: 'wa:1:keep' }],
        ],
      },
    })
  })

  it('remembers open alerts across a restart', async () => {
    const t = await app()
    expect(await call(t, { key: 'kitchen' })).toBe('sent')
    const again = new AlertService({
      defs: [lamp],
      db: t.db,
      telegram: t.telegramStore,
      client: t.fakeTelegram,
      host: () => t.host,
      log: pino({ level: 'silent' }),
      now,
    })
    expect(await again.forOwner('test').raise(lamp, 'kitchen', { text: 'x' })).toBe('open')
    expect(t.fakeTelegram.sent).toHaveLength(1)
  })

  it('sends nothing while Telegram is off, and records nothing, so a later raise sends', async () => {
    const t = await app({ telegram: false })
    expect(await call(t, { key: 'kitchen' })).toBe('no-telegram')
    await t.telegramStore.update({ mode: 'on' })
    expect(await call(t, { key: 'kitchen' })).toBe('no-telegram')
    await t.telegramStore.update({ chatId: CHAT })
    expect(await call(t, { key: 'kitchen' })).toBe('sent')
  })

  it('records nothing when Telegram refuses it, so a raise once the door answers tries again', async () => {
    const t = await app()
    t.fakeTelegram.fail('sendMessage', 503, 'Service Unavailable')
    expect(await call(t, { key: 'kitchen' })).toBe('failed')
    // Until the door answers, the key waits for its one retry (#1192); another send landing is
    // an answer.
    expect(await call(t, { key: 'kitchen' })).toBe('failed')
    expect(t.fakeTelegram.sent).toHaveLength(1)
    expect(await call(t, { key: 'hall' })).toBe('sent')
    expect(await call(t, { key: 'kitchen' })).toBe('sent')
    // A gateway that gave up (502) may have delivered it: kept as sent, never sent twice (#194).
    t.fakeTelegram.fail('sendMessage', 502, 'Bad Gateway')
    expect(await call(t, { key: 'porch' })).toBe('sent')
    expect(await call(t, { key: 'porch' })).toBe('open')
  })

  it('keeps an older hold when a resend fails', async () => {
    const t = await app()
    await call(t, { key: 'kitchen' })
    await press(t, 'wa:1:snooze')
    clock = new Date(T0.getTime() + 61 * 60_000)
    t.fakeTelegram.fail('sendMessage', 503, 'Service Unavailable')
    expect(await call(t, { key: 'kitchen' })).toBe('failed')
    expect(await call(t, { key: 'hall' })).toBe('sent')
    expect(await call(t, { key: 'kitchen' })).toBe('sent')
  })

  it('stays quiet while switched off, and uses the owner’s options', async () => {
    const t = await app()
    const res = await t.call('PATCH', '/v1/alerts/test.lamp', {
      token: t.admin,
      body: { on: false, options: { hours: 0.5 } },
    })
    expect(res.status).toBe(200)
    expect(await call(t, { key: 'kitchen' })).toBe('off')
    const ctx = t.host.context('test', new AbortController().signal)
    expect(await ctx.alerts.options(lamp)).toEqual({ hours: 0.5, loud: true })
  })

  it('refuses keys and buttons Telegram or core couldn’t handle', async () => {
    const t = await app()
    const alerts = t.alerts.forOwner('test')
    await expect(alerts.raise(lamp, '', { text: 'x' })).rejects.toThrow(/key/)
    await expect(
      alerts.raise(lamp, 'k', { text: 'x', buttons: [[{ text: 'Bad', id: 'Has Spaces' }]] }),
    ).rejects.toThrow(/button id/)
    await expect(t.alerts.forOwner('other').raise(lamp, 'k', { text: 'x' })).rejects.toThrow(
      /isn't one of its own/,
    )
  })

  it('sends a photo with the text as its caption', async () => {
    const t = await app()
    expect(await call(t, { key: 'door', photo: true })).toBe('sent')
    const [photo] = t.fakeTelegram.calls.flatMap((c) => (c.method === 'sendPhoto' ? [c.body] : []))
    expect(photo).toMatchObject({
      chat_id: CHAT,
      caption: '💡 <b>door</b> has been on for 3h 5m. Turn it off?',
      parse_mode: 'HTML',
      photo: { mediaType: 'image/jpeg' },
    })
    expect(photo?.reply_markup?.inline_keyboard[0]?.[0]?.callback_data).toBe('wa:1:off')
  })
})

describe('pressing an alert’s button', () => {
  it('snoozes: the answer replaces the message, and the key waits out the snooze', async () => {
    const t = await app()
    await call(t, { key: 'kitchen' })
    await press(t, 'wa:1:snooze')
    expect(edits(t)).toEqual([
      {
        method: 'editMessage',
        caption: false,
        body: { chat_id: CHAT, message_id: 7, text: '⏰ Later.', parse_mode: 'HTML' },
      },
    ])
    expect(await call(t, { key: 'kitchen' })).toBe('snoozed')
    clock = new Date(T0.getTime() + 61 * 60_000)
    expect(await call(t, { key: 'kitchen' })).toBe('sent')
    // The same row, so buttons on the older message still work.
    expect(t.fakeTelegram.sent[1]?.reply_markup?.inline_keyboard[0]?.[0]?.callback_data).toBe(
      'wa:1:off',
    )
  })

  it('mutes until the plugin resolves it, which may say so', async () => {
    const t = await app()
    await call(t, { key: 'kitchen' })
    await press(t, 'wa:1:keep')
    clock = new Date(T0.getTime() + 24 * 60 * 60_000)
    expect(await call(t, { key: 'kitchen' })).toBe('muted')
    expect(await call(t, { key: 'kitchen', resolve: true, text: 'Back to **normal**.' })).toBe(
      'resolved',
    )
    expect(t.fakeTelegram.sent.at(-1)?.text).toBe('Back to <b>normal</b>.')
    expect(await call(t, { key: 'kitchen', resolve: true, text: 'again' })).toBe('none')
    expect(await call(t, { key: 'kitchen' })).toBe('sent')
  })

  it('resolves, and the cooldown still spaces two messages for one key', async () => {
    const t = await app()
    await call(t, { key: 'kitchen' })
    await press(t, 'wa:1:off')
    expect(edits(t)[0]?.body.text).toBe('✅ kitchen off.')
    expect(await call(t, { key: 'kitchen' })).toBe('cooldown')
    clock = new Date(T0.getTime() + 6 * 60_000)
    expect(await call(t, { key: 'kitchen' })).toBe('sent')
  })

  it('edits a photo’s caption', async () => {
    const t = await app()
    await call(t, { key: 'door', photo: true })
    await press(t, 'wa:1:snooze', msg(9, true))
    expect(edits(t)[0]).toMatchObject({ caption: true, body: { message_id: 9, text: '⏰ Later.' } })
  })

  it('sends the answer apart when there is no message, or the edit fails', async () => {
    const t = await app()
    await call(t, { key: 'kitchen' })
    await press(t, 'wa:1:snooze', null)
    t.fakeTelegram.fail('editMessage', 400, 'Bad Request: message to edit not found')
    await press(t, 'wa:1:keep')
    expect(t.fakeTelegram.sent.slice(1).map((m) => m.text)).toEqual(['⏰ Later.', 'Keeping it on.'])
  })

  it('says an old or unknown button has expired', async () => {
    const t = await app()
    await press(t, 'wa:99:off')
    await press(t, 'wa:x:off')
    expect(edits(t).map((e) => e.body.text)).toEqual([
      '⌛ That alert has expired.',
      '⌛ That alert has expired.',
    ])
  })

  it('passes on a refusal and keeps the buttons; hides a bug; gives up on a slow plugin', async () => {
    const t = await app()
    await call(t, { key: 'kitchen' })
    await press(t, 'wa:1:refuse')
    await press(t, 'wa:1:bug')
    await press(t, 'wa:1:slow')
    expect(edits(t)).toEqual([])
    expect(t.fakeTelegram.sent.slice(1).map((m) => m.text)).toEqual([
      '⚠️ The &lt;bridge&gt; is down.',
      "⚠️ Something went wrong. The details are in core's log.",
      '⚠️ That took too long. Try again in a moment.',
    ])
    expect(await call(t, { key: 'kitchen' })).toBe('open')
  })

  it('arrives from Telegram as "wa:" data, ahead of v0.1', async () => {
    const t = await app()
    await call(t, { key: 'kitchen' })
    await t.telegram.start()
    // A press in the poll that catches up after a start would be late (#86).
    await vi.waitFor(() => {
      expect(t.telegram.caughtUp()).toBe(true)
    })
    const update: TgUpdate = {
      update_id: 500,
      callback_query: { id: 'cb1', data: 'wa:1:off', message: msg(3) },
    }
    t.fakeTelegram.push(update)
    await vi.waitFor(() => {
      expect(edits(t)).toHaveLength(1)
    })
    await t.telegram.stop()
    expect(edits(t)[0]?.body).toMatchObject({ message_id: 3, text: '✅ kitchen off.' })
    expect(t.fakeTelegram.calls.some((c) => c.method === 'answerCallbackQuery')).toBe(true)
  })
})

describe('alert logs', () => {
  it('name the alert and what happened, never the text or the key', async () => {
    const t = await app()
    const lines: string[] = []
    const alerts = new AlertService({
      defs: [lamp],
      db: t.db,
      telegram: t.telegramStore,
      client: t.fakeTelegram,
      host: () => t.host,
      log: pino({ level: 'debug' }, { write: (s: string) => lines.push(s) }),
      now,
    })
    const own = alerts.forOwner('test')
    await own.raise(lamp, 'secret-room', { text: 'Private words', buttons })
    await own.raise(lamp, 'secret-room', { text: 'Private words' })
    await alerts.press(CHAT, msg(7), 'wa:1:refuse', new AbortController().signal)
    await alerts.press(CHAT, msg(7), 'wa:1:snooze', new AbortController().signal)
    await own.resolve(lamp, 'secret-room', { text: 'Private words' })
    expect(lines.length).toBeGreaterThan(4)
    const all = lines.join('\n')
    expect(all).toContain('test.lamp')
    expect(all).not.toMatch(/Private|secret-room|is down/)
  })

  it('log only a sent alert at info, so a poll that raises every 10 seconds stays quiet', async () => {
    const t = await app()
    const lines: { level: number; status?: string }[] = []
    const alerts = new AlertService({
      defs: [lamp],
      db: t.db,
      telegram: t.telegramStore,
      client: t.fakeTelegram,
      host: () => t.host,
      log: pino({ level: 'debug' }, { write: (s: string) => lines.push(JSON.parse(s) as never) }),
      now,
    })
    const own = alerts.forOwner('test')
    for (let i = 0; i < 5; i++) await own.raise(lamp, 'kitchen', { text: 'x' })
    const raised = lines.filter((l) => l.status !== undefined)
    expect(raised.map((l) => [l.status, l.level])).toEqual([
      ['sent', 30],
      ['open', 20],
      ['open', 20],
      ['open', 20],
      ['open', 20],
    ])
  })
})

describe('alert settings', () => {
  it('shows every alert to admins, with its options and their schema', async () => {
    const t = await app()
    await call(t, { key: 'kitchen' })
    const res = await t.call('GET', '/v1/alerts', { token: t.admin })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { telegram: unknown; alerts: Record<string, unknown>[] }
    expect(body.telegram).toEqual({ on: true, chatSet: true })
    expect(body.alerts).toEqual([
      expect.objectContaining({
        name: 'test.lamp',
        owner: 'test',
        title: 'Lamp left on',
        on: true,
        defaultOn: true,
        options: { hours: 3, loud: true },
        active: 1,
        schema: expect.objectContaining({
          properties: expect.objectContaining({
            hours: expect.objectContaining({ type: 'number' }) as unknown,
          }) as unknown,
        }) as unknown,
      }),
    ])
  })

  it('refuses unknown alerts and options, bad values, and non-admins', async () => {
    const t = await app()
    const patch = (name: string, body: unknown, token = t.admin) =>
      t.call('PATCH', `/v1/alerts/${name}`, { token, body })
    expect((await patch('test.nope', { on: false })).status).toBe(404)
    expect((await patch('test.lamp', { options: { volume: 3 } })).status).toBe(400)
    expect((await patch('test.lamp', { options: { hours: 99 } })).status).toBe(400)
    expect((await patch('test.lamp', { on: 'yes' })).status).toBe(400)
    const token = await t.tokens.create('widget', ['plugin:test'])
    expect((await patch('test.lamp', { on: false }, token.token)).status).toBe(403)
    expect((await t.call('GET', '/v1/alerts', { token: token.token })).status).toBe(403)
  })

  it('falls back to defaults for a stored option that no longer fits', async () => {
    const t = await app()
    await t.alerts.update('test.lamp', { options: { hours: 5 } })
    t.db.sqlite.exec(
      `UPDATE settings SET value = '{"on":true,"options":{"hours":"lots","loud":false}}' WHERE owner = 'alerts'`,
    )
    const ctx = t.host.context('test', new AbortController().signal)
    expect(await ctx.alerts.options(lamp)).toEqual({ hours: 3, loud: false })
  })

  it('never sends a removed alert, and a restore brings it back as it was (#937)', async () => {
    const t = await app()
    const res = await t.call('PATCH', '/v1/alerts/test.lamp', {
      token: t.admin,
      body: { removed: true },
    })
    expect(res.status).toBe(200)
    expect(await call(t, { key: 'kitchen' })).toBe('off')
    expect((await t.alerts.view()).alerts).toEqual([
      expect.objectContaining({ name: 'test.lamp', on: true, removed: true }),
    ])
    await t.alerts.update('test.lamp', { removed: false })
    expect(await call(t, { key: 'kitchen' })).toBe('sent')
  })

  it('refuses to remove one of core’s own alerts (#937)', async () => {
    const t = await testApp({ plugins: [testPlugin()], automations: true })
    const res = await t.call('PATCH', '/v1/alerts/core.automation', {
      token: t.admin,
      body: { removed: true },
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { message?: string }
    expect(body.message).toBe(
      `"core.automation" is core's own: it can be switched off, not removed.`,
    )
  })
})

describe('defining alerts', () => {
  it('refuses options that aren’t numbers or switches, or have no default', () => {
    expect(() =>
      defineAlert({
        name: 'test.a',
        title: 'A',
        description: 'A.',
        options: z.object({ s: z.string().default('x') }),
      }),
    ).toThrow(/number or a boolean/)
    expect(() =>
      defineAlert({
        name: 'test.a',
        title: 'A',
        description: 'A.',
        options: z.object({ n: z.number() }),
      }),
    ).toThrow(/default/)
    expect(() => defineAlert({ name: 'nodot', title: 'A', description: 'A.' })).toThrow()
  })

  it('refuses an alert outside the plugin’s prefix, or one defined twice', async () => {
    const other = defineAlert({ name: 'other.x', title: 'X', description: 'X.' })
    const plugin = (alerts: AlertDef[]) => testPlugin({ alerts })
    await expect(testApp({ plugins: [plugin([other])] })).rejects.toThrow(
      /must start with "test\."/,
    )
    await expect(testApp({ plugins: [plugin([lamp, lamp])] })).rejects.toThrow(/twice/)
  })

  it('gives plugin tests a fake that keeps one alert open per key', async () => {
    const f = fakeContext({ alertsOff: [] })
    expect(await f.ctx.alerts.raise(lamp, 'k', { text: 'x' })).toBe('sent')
    expect(await f.ctx.alerts.raise(lamp, 'k', { text: 'x' })).toBe('open')
    expect(await f.ctx.alerts.resolve(lamp, 'k')).toBe(true)
    expect(f.raised.map((r) => r.status)).toEqual(['sent', 'open'])
    expect(
      await fakeContext({ alertsOff: ['test.lamp'] }).ctx.alerts.raise(lamp, 'k', { text: 'x' }),
    ).toBe('off')
  })
})

describe('the example plugin and the command line', () => {
  let cleanup: (() => Promise<void>) | undefined
  afterEach(async () => {
    await cleanup?.()
    cleanup = undefined
  })

  it('cli: lists alerts, switches one and sets its options', async () => {
    const home = await tempHome()
    cleanup = home.cleanup
    const config = testConfig(home.home, { devPlugins: true })
    const core = await startCore(config, { stdout: false, plugins: [examplePlugin] })
    await core.stop('test')
    const listed = await listAlerts(config, [examplePlugin])
    // The portals' alerts, then core's own, as the hub lists them.
    expect(listed.alerts.map((a) => [a.name, a.on, a.options])).toEqual([
      ['example.reminder', true, { snoozeMinutes: 10 }],
      ['core.back', true, { downtimeMinutes: 5 }],
      ['core.automation', true, {}],
      ['core.automationStopped', true, {}],
    ])
    // Core's own are set here too, and switched off rather than removed.
    const back = await setAlert(config, 'core.back', { options: { downtimeMinutes: 15 } }, [
      examplePlugin,
    ])
    expect(back.options).toEqual({ downtimeMinutes: 15 })
    await expect(setAlert(config, 'core.back', { removed: true }, [examplePlugin])).rejects.toThrow(
      /switched off, not removed/,
    )
    expect(listed.telegram).toEqual({ on: false, chatSet: false })
    expect((await setAlert(config, 'example.reminder', { on: false }, [examplePlugin])).on).toBe(
      false,
    )
    const set = await setAlert(
      config,
      'example.reminder',
      { options: Object.fromEntries([parseOption('snoozeMinutes=30')]) },
      [examplePlugin],
    )
    expect(set.options).toEqual({ snoozeMinutes: 30 })
    await expect(
      setAlert(config, 'example.reminder', { options: { snoozeMinutes: 0 } }, [examplePlugin]),
    ).rejects.toThrow(/snoozeMinutes/)
    await expect(setAlert(config, 'example.nope', { on: true }, [examplePlugin])).rejects.toThrow(
      /No alert/,
    )
    expect(parseOption('loud=false')).toEqual(['loud', false])
    expect(() => parseOption('nonsense')).toThrow()
    expect(parseAlertSettings(['quiet=drop', 'snoozeMinutes=5'])).toEqual({
      options: { snoozeMinutes: 5 },
      quiet: 'drop',
    })
    expect(await setDelivery(config, ['quiet=22:00-07:00', 'perHour=6'])).toEqual({
      quietHours: { start: '22:00', end: '07:00' },
      perHour: 6,
      expiryMinutes: 30,
    })
    await expect(setDelivery(config, ['perHour=0'])).rejects.toThrow(/perHour/)
    expect((await listAlerts(config, [examplePlugin])).delivery.perHour).toBe(6)
  })

  it('the example reminder snoozes and ends', async () => {
    clock = T0
    const t = await testApp({ now })
    await t.telegramStore.update({ mode: 'on', chatId: CHAT })
    const nudge = (input: object) => t.host.call('example.nudge', input)
    expect(await nudge({ key: 'demo' })).toEqual({ ok: true, output: { status: 'sent' } })
    await press(t, 'wa:1:snooze')
    expect(edits(t)[0]?.body.text).toBe('⏰ Snoozed for 10 min.')
    expect(await nudge({ key: 'demo' })).toEqual({ ok: true, output: { status: 'snoozed' } })
    expect(await nudge({ key: 'demo', done: true })).toEqual({
      ok: true,
      output: { status: 'resolved' },
    })
  })
})

describe('delivery: quiet hours, the ceiling and one retry (#209)', () => {
  const at = (iso: string) => {
    clock = new Date(iso)
  }
  const tries = (t: TestApp, key: string) =>
    t.fakeTelegram.sent.filter((m) => m.text.includes(`<b>${key}</b>`)).length
  const texts = (t: TestApp) => t.fakeTelegram.delivered.map((m) => m.text)
  /** Another alert service over the test app's database: a restart, or more alerts. */
  const service = (t: TestApp, defs: AlertDef[]) =>
    new AlertService({
      defs,
      db: t.db,
      telegram: t.telegramStore,
      client: t.fakeTelegram,
      host: () => t.host,
      log: pino({ level: 'silent' }),
      now,
      timeZone: () => 'UTC',
    })
  const bell = defineAlert({ name: 'test.bell', title: 'Doorbell', description: 'A ring.' })

  it('holds or drops an alert raised in quiet hours, as its kind says, and sends a held one when they end, after a restart too', async () => {
    const t = await app()
    const res = await t.call('PATCH', '/v1/alerts', {
      token: t.admin,
      body: { quietHours: { start: '22:00', end: '07:00' } },
    })
    expect(res.status).toBe(200)
    at('2026-03-01T21:00:00.000Z')
    expect(await call(t, { key: 'porch' })).toBe('sent')
    at('2026-03-01T23:00:00.000Z')
    // Held by default; the latest message for the key waits, once.
    expect(await call(t, { key: 'kitchen' })).toBe('snoozed')
    expect(await call(t, { key: 'kitchen', text: 'Kitchen, **later**.' })).toBe('snoozed')
    // The end of an alert the owner saw waits too.
    expect(await call(t, { key: 'porch', resolve: true, text: 'Porch **fine**.' })).toBe('resolved')
    const drop = await t.call('PATCH', '/v1/alerts/test.lamp', {
      token: t.admin,
      body: { quiet: 'drop' },
    })
    expect(drop.status).toBe(200)
    expect(await call(t, { key: 'hall' })).toBe('off')
    at('2026-03-02T06:59:00.000Z')
    await t.alerts.tick()
    expect(t.fakeTelegram.delivered).toHaveLength(1)

    // Core restarts in the night: what waits was saved, buttons included.
    const again = service(t, [lamp])
    at('2026-03-02T07:00:05.000Z')
    await again.tick()
    await again.tick()
    expect(t.fakeTelegram.delivered.slice(1)).toEqual([
      expect.objectContaining({
        text: 'Kitchen, <b>later</b>.',
        reply_markup: expect.objectContaining({
          inline_keyboard: expect.arrayContaining([
            [
              { text: 'Turn off', callback_data: 'wa:2:off' },
              { text: 'Snooze', callback_data: 'wa:2:snooze' },
            ],
          ]) as unknown,
        }) as unknown,
      }),
      expect.objectContaining({ text: 'Porch <b>fine</b>.', disable_notification: true }),
    ])
    expect(await again.forOwner('test').raise(lamp, 'kitchen', { text: 'x' })).toBe('open')
  })

  it('keeps only the newest held alert of each kind overnight, and sends a few when quiet hours end, the rest in one silent summary', async () => {
    const t = await app()
    const kinds = ['a', 'b', 'c', 'd'].map((k) =>
      defineAlert({ name: `test.${k}`, title: `Kind ${k}`, description: 'A test alert.' }),
    )
    const alerts = service(t, [lamp, ...kinds])
    await alerts.updateDelivery({ quietHours: { start: '22:00', end: '07:00' } })
    const own = alerts.forOwner('test')
    const photo = { mediaType: 'image/jpeg' as const, data: new Uint8Array([1, 2, 3]) }
    // A busy camera: a new key for every event, each with a photo. One waits, the rest fold.
    for (let i = 0; i < 20; i++) {
      at(`2026-03-01T23:${String(i).padStart(2, '0')}:00.000Z`)
      expect(await own.raise(lamp, `event-${String(i)}`, { text: 'Motion', photo })).toBe('snoozed')
    }
    expect((await alerts.view()).waiting).toEqual({ held: 1, retrying: 0, folded: 19 })
    for (const [i, kind] of kinds.entries()) {
      at(`2026-03-02T01:0${String(i)}:00.000Z`)
      await own.raise(kind, 'one', { text: `${kind.title} happened` })
    }
    // A key already folded stays folded.
    expect(await own.raise(lamp, 'event-3', { text: 'Motion again' })).toBe('snoozed')
    expect((await alerts.view()).waiting).toEqual({ held: 5, retrying: 0, folded: 19 })

    at('2026-03-02T07:00:05.000Z')
    await alerts.tick()
    await alerts.tick()
    expect(texts(t)).toEqual([
      'Kind b happened',
      'Kind c happened',
      'Kind d happened',
      '🔕 <b>21 more alerts</b> came in while the chat was kept quiet:\n• test: Lamp left on ×20, Kind a ×1',
    ])
    expect(t.fakeTelegram.delivered[3]?.disable_notification).toBe(true)
    expect(t.fakeTelegram.calls.filter((c) => c.method === 'sendPhoto')).toEqual([])
  })

  it('reaches the chat as a few messages and one silent summary when ten come in a minute, and the doorbell still rings', async () => {
    const t = await app()
    const alerts = service(t, [lamp, bell])
    const own = alerts.forOwner('test')
    await alerts.updateDelivery({ perHour: 3 })
    await alerts.update('test.bell', { quiet: 'send' })
    const statuses: string[] = []
    for (let i = 0; i < 10; i++) {
      clock = new Date(T0.getTime() + i * 5_000)
      statuses.push(await own.raise(lamp, `room-${String(i)}`, { text: `Private ${String(i)}` }))
    }
    expect(statuses).toEqual([
      ...Array<string>(3).fill('sent'),
      ...Array<string>(7).fill('cooldown'),
    ])
    // An alert that may break quiet hours breaks the ceiling too.
    expect(await own.raise(bell, 'front', { text: 'Ding' })).toBe('sent')
    // A folded alert that ends leaves the summary.
    expect(await own.resolve(lamp, 'room-9')).toBe(true)
    await alerts.tick()
    expect(t.fakeTelegram.delivered).toHaveLength(4)
    // The doorbell counted toward the hour: the summary waits until it has room, then goes once.
    clock = new Date(T0.getTime() + 60 * 60_000 + 1_000)
    await alerts.tick()
    expect(t.fakeTelegram.delivered).toHaveLength(4)
    clock = new Date(T0.getTime() + 61 * 60_000)
    await alerts.tick()
    await alerts.tick()
    expect(t.fakeTelegram.delivered).toHaveLength(5)
    expect(t.fakeTelegram.delivered[4]).toMatchObject({
      disable_notification: true,
      text: '🔕 <b>6 more alerts</b> came in while the chat was kept quiet:\n• test: Lamp left on ×6',
    })
  })

  it('retries a send that surely did not land once, not after it expired, and never one that may have landed', async () => {
    const t = await app()
    t.fakeTelegram.fail('sendMessage', 503, 'Service Unavailable')
    expect(await call(t, { key: 'kitchen' })).toBe('failed')
    await t.alerts.tick()
    expect(tries(t, 'kitchen')).toBe(1)
    at('2026-03-01T12:00:31.000Z')
    await t.alerts.tick()
    expect(tries(t, 'kitchen')).toBe(2)
    expect(t.fakeTelegram.delivered).toHaveLength(1)

    // Once only: a retry that fails too is final.
    t.fakeTelegram.fail('sendMessage', 503, 'Service Unavailable', 2)
    expect(await call(t, { key: 'hall' })).toBe('failed')
    at('2026-03-01T12:01:02.000Z')
    await t.alerts.tick()
    at('2026-03-01T12:05:00.000Z')
    await t.alerts.tick()
    expect(tries(t, 'hall')).toBe(2)

    // Past its expiry (30 minutes by default) it's dropped, whatever kept it waiting.
    t.fakeTelegram.fail('sendMessage', 503, 'Service Unavailable')
    expect(await call(t, { key: 'attic' })).toBe('failed')
    t.fakeTelegram.fail('sendMessage', 429, 'Too Many Requests', 1, 3600)
    expect(await call(t, { key: 'porch' })).toBe('failed')
    at('2026-03-01T12:36:00.000Z')
    await t.alerts.tick()
    expect([tries(t, 'attic'), tries(t, 'porch')]).toEqual([1, 1])

    // A gateway that gave up may have delivered it: kept as sent, never sent again.
    t.fakeTelegram.fail('sendMessage', 502, 'Bad Gateway')
    expect(await call(t, { key: 'cellar' })).toBe('sent')
    at('2026-03-01T12:40:00.000Z')
    await t.alerts.tick()
    expect(tries(t, 'cellar')).toBe(1)
    expect(await call(t, { key: 'cellar' })).toBe('open')
  })

  it('sends a key raised on every poll once while the door is down, keeps its one retry, and sends at once when the door answers (#1192)', async () => {
    const t = await app()
    let down = true
    let answered: number | null = null
    t.fakeTelegram.outage = (method) =>
      down && method === 'sendMessage'
        ? new TelegramUnreachable(method, false, undefined)
        : undefined
    const lines: { msg: string; err?: { stack?: string } }[] = []
    const alerts = new AlertService({
      defs: [lamp],
      db: t.db,
      telegram: t.telegramStore,
      client: t.fakeTelegram,
      host: () => t.host,
      log: pino({ level: 'debug' }, { write: (s: string) => lines.push(JSON.parse(s) as never) }),
      now,
      timeZone: () => 'UTC',
      doorAnswered: () => answered,
    })
    const own = alerts.forOwner('test')
    const poll = async (i: number) => {
      clock = new Date(T0.getTime() + i * 20_000)
      return own.raise(lamp, 'server', { text: `Down, poll ${String(i)}` })
    }
    // A connection check raising on every poll, as Ring's does: one send, one retry waiting.
    for (let i = 0; i < 10; i++) expect(await poll(i)).toBe('failed')
    expect(t.fakeTelegram.sent).toHaveLength(1)
    expect((await alerts.view()).waiting.retrying).toBe(1)
    // The retry goes with the newest text, and it is the one: later raises still send nothing.
    await alerts.tick()
    expect(t.fakeTelegram.sent.map((m) => m.text)).toEqual(['Down, poll 0', 'Down, poll 9'])
    for (let i = 10; i < 15; i++) expect(await poll(i)).toBe('failed')
    expect(t.fakeTelegram.sent).toHaveLength(2)
    const failed = lines.filter((l) => l.msg === 'an alert could not be sent')
    expect(failed).toHaveLength(2)
    expect(failed.filter((l) => l.err?.stack !== undefined)).toHaveLength(1)

    // The door answers again: the next raise sends at once.
    down = false
    answered = T0.getTime() + 15 * 20_000
    expect(await poll(16)).toBe('sent')
    expect(t.fakeTelegram.delivered.map((m) => m.text)).toEqual(['Down, poll 16'])
  })
})

describe('alerts nothing answers (#1191)', () => {
  const ring = ringPlugin()
  const def = (name: string) => {
    const found = ring.alerts.find((a) => a.name === name)
    if (found === undefined) throw new Error(`no alert ${name}`)
    return found
  }
  const service = (t: TestApp, defs: readonly AlertDef[]) =>
    new AlertService({
      defs,
      db: t.db,
      telegram: t.telegramStore,
      client: t.fakeTelegram,
      host: () => t.host,
      log: pino({ level: 'silent' }),
      now,
    })
  const active = async (alerts: AlertService) =>
    Object.fromEntries((await alerts.view()).alerts.map((a) => [a.name, a.active]))

  it('closes a Ring person alert once it goes, stops counting rows left open, and keeps the connection’s open', async () => {
    const t = await app()
    const person = def('ring.person')
    const down = def('ring.connectionDown')
    // An older version, before the flag: a doorbell alert it sent stayed open.
    const before = defineAlert({ name: 'ring.doorbell', title: 'Doorbell', description: 'A ring.' })
    expect(
      await service(t, [before]).forOwner('ring').raise(before, 'event-1', { text: 'Ding' }),
    ).toBe('sent')

    const alerts = service(t, ring.alerts)
    const own = alerts.forOwner('ring')
    clock = new Date(T0.getTime() + 60_000)
    expect(await own.raise(person, 'event-2', { text: 'Person' })).toBe('sent')
    // A sent person alert is closed, so the same key raises afresh instead of answering 'open'.
    expect(await own.raise(person, 'event-2', { text: 'Person again' })).toBe('sent')
    expect(await own.raise(down, 'server', { text: 'Ring connection down' })).toBe('sent')
    clock = new Date(T0.getTime() + 2 * 60_000)
    expect(await own.raise(down, 'server', { text: 'Ring connection down' })).toBe('open')
    expect(await active(alerts)).toEqual({
      'ring.doorbell': 0,
      'ring.person': 0,
      'ring.motion': 0,
      'ring.connectionDown': 1,
    })
    // The connection's alert waits until Ring is reachable again.
    expect(await own.resolve(down, 'server', { text: 'Ring is reachable again.' })).toBe(true)
    expect((await active(alerts))['ring.connectionDown']).toBe(0)
  })
})
