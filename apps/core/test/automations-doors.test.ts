// An automation's summary, availability and last run (#159), and /automations: through the HTTP
// route and the fake Telegram and AI clients. Synthetic data only.
import {
  defineAction,
  defineAutomation,
  defineEvent,
  defineManifest,
  definePlugin,
  EventId,
  implement,
  MAX_BUTTON_DATA_BYTES,
  SDK_API_VERSION,
  type AutomationSpec,
  type PluginDef,
} from '@silas/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { AutomationView } from '../src/automations/engine.ts'
import { availability, summarize } from '../src/automations/summary.ts'
import { formatAutomation } from '../src/ops/automations.ts'
import { automationsReply, MAX_LISTED, type AutomationsDoor } from '../src/telegram/automations.ts'
import type { SendMessage, TgUpdate } from '../src/telegram/client.ts'
import { testApp, type TestApp } from './helpers.ts'

const CHAT = 1001

const ding = defineEvent({
  topic: 'zorbulon.ding',
  description: 'Sent when the synthetic bell rings, with its id.',
  payload: z.object({ bell: EventId }),
  retain: false,
})
const glow = defineAction({
  name: 'zorbulon.glow',
  label: 'Light a lamp',
  description: 'Sets a synthetic lamp.',
  input: z.object({ lamp: z.string(), minutes: z.number() }),
  output: z.object({ ok: z.boolean() }),
  mutates: false,
})
const lamps = defineAction({
  name: 'zorbulon.lamps',
  description: 'Lists the synthetic lamps.',
  input: z.object({}),
  output: z.object({ choices: z.array(z.object({ value: z.string(), label: z.string() })) }),
  mutates: false,
})

const glowed: string[] = []
const bellGlow = defineAutomation({
  id: 'zorbulon.bellGlow',
  title: 'Bell lights a lamp',
  description: 'Synthetic.',
  spec: {
    trigger: { event: 'zorbulon.ding' },
    conditions: [],
    actions: [
      { call: 'zorbulon.glow', input: { lamp: { param: 'lamp' }, minutes: { param: 'minutes' } } },
    ],
    params: {
      lamp: { type: 'choice', label: 'Lamp', from: 'zorbulon.lamps' },
      minutes: { type: 'number', label: 'Minutes on', min: 1, max: 60, default: 5 },
    },
    cooldownSeconds: 0,
  },
})

const zorbulon: PluginDef = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Example Portal',
    version: '0.0.0',
    description: 'A synthetic portal.',
    apiVersion: SDK_API_VERSION,
  }),
  events: [ding],
  actions: [
    implement(glow, ({ lamp }) => {
      glowed.push(lamp)
      return { ok: true }
    }),
    implement(lamps, () => ({ choices: [{ value: 'lampA', label: 'Lamp A' }] })),
  ],
  automations: [bellGlow],
})

const clock = new Date('2026-03-20T12:00:00.000Z')
const now = () => clock

let running: TestApp[] = []
afterEach(async () => {
  for (const t of running) await t.telegram.stop()
  running = []
})

async function app(): Promise<TestApp> {
  glowed.length = 0
  const t = await testApp({ plugins: [zorbulon], now, automations: true })
  running.push(t)
  return t
}

const view = async (t: TestApp, id = 'zorbulon.bellGlow'): Promise<AutomationView> => {
  const res = await t.call('GET', '/v1/automations', { token: t.admin })
  const { automations: all } = (await res.json()) as { automations: AutomationView[] }
  const a = all.find((x) => x.id === id)
  if (a === undefined) throw new Error(`no ${id}`)
  return a
}

describe('an automation in GET /v1/automations (#159)', () => {
  it('has a summary from the contracts, says why it cannot run, and the PATCH switch-on is refused with that reason', async () => {
    const t = await app()
    const before = await view(t)
    expect(before.summary).toBe('When the synthetic bell rings: light a lamp (Lamp, Minutes on)')
    expect(before).toMatchObject({
      on: false,
      available: false,
      reason: '"Lamp" needs a value.',
      lastRun: null,
      choicesFrom: { lamp: 'zorbulon.lamps' },
    })

    const refused = await t.call('PATCH', '/v1/automations/zorbulon.bellGlow', {
      token: t.admin,
      body: { on: true },
    })
    expect(refused.status).toBe(400)
    expect(await refused.json()).toMatchObject({ problems: ['"Lamp" needs a value.'] })
    expect((await view(t)).on).toBe(false)

    const set = await t.call('PATCH', '/v1/automations/zorbulon.bellGlow', {
      token: t.admin,
      body: { on: true, params: { lamp: 'lampA' } },
    })
    expect(set.status).toBe(200)
    t.bus.publish('zorbulon.ding', { bell: 'front' }, { retain: false })
    await t.delivery?.idle()
    await t.automations?.idle()
    expect(glowed).toEqual(['lampA'])
    expect(await view(t)).toMatchObject({
      available: true,
      reason: null,
      lastRun: { at: clock.toISOString(), outcome: 'done' },
    })
  })

  it('reads an event, a field and an action with no description or label as words (#812)', () => {
    const press = defineEvent({
      topic: 'zorbulon.bellPressed',
      description: 'Sent once per press of a synthetic bell, seen within a minute.',
      payload: z.object({ bellId: z.string() }),
    })
    const targets = (described: boolean) => ({
      event: () => (described ? press : undefined),
      action: () => undefined,
      alert: () => undefined,
      nudge: () => undefined,
    })
    const spec: AutomationSpec = {
      trigger: { event: 'zorbulon.bellPressed' },
      conditions: [
        { payload: 'bellId', op: 'eq', value: 'front' },
        { latest: 'zorbulon.updated', path: 'lampsOn', op: 'gt', value: 0 },
      ],
      actions: [{ call: 'zorbulon.dim_all', input: {} }],
      params: {},
      ...{ cooldownSeconds: 0, maxRunsPerHour: 60 },
    }
    const rest =
      'if bell id is front and lamps on in the latest "zorbulon updated" is above 0: zorbulon dim all'
    expect(summarize(spec, targets(false))).toBe(`When "zorbulon bell pressed" comes, ${rest}`)
    expect(summarize(spec, targets(true))).toBe(`On each press of a synthetic bell, ${rest}`)
  })

  it('reads an event by its label, and an on-or-off action as the switch the call sets (#1492)', () => {
    const changed = defineEvent({
      topic: 'zorbulon.updated',
      label: 'the lamps change',
      description: 'What the synthetic lamps show, at least once a minute.',
      payload: z.object({ lampsOn: z.number() }),
    })
    const flip = implement(
      defineAction({
        name: 'zorbulon.set',
        label: 'Turn lamps on or off',
        description: 'Turns the synthetic lamps on or off.',
        input: z.object({ on: z.boolean() }),
        output: z.object({}),
        mutates: true,
      }),
      () => ({}),
    )
    const targets = {
      event: () => changed,
      action: () => flip,
      alert: () => undefined,
      nudge: () => undefined,
    }
    const spec = (on: boolean): AutomationSpec => ({
      trigger: { event: 'zorbulon.updated' },
      conditions: [{ latest: 'zorbulon.updated', path: 'lampsOn', op: 'gt', value: 0 }],
      actions: [{ call: 'zorbulon.set', input: { on } }],
      params: {},
      ...{ cooldownSeconds: 0, maxRunsPerHour: 60 },
    })
    const rest = 'if lamps on in the latest "the lamps change" is above 0: turn lamps'
    expect(summarize(spec(false), targets)).toBe(`When the lamps change, ${rest} off`)
    expect(summarize(spec(true), targets)).toBe(`When the lamps change, ${rest} on`)
  })

  it('counts a sun trigger’s offset in minutes, one minute in the singular', () => {
    const none = { event: () => undefined, action: () => undefined, alert: () => undefined }
    const targets = { ...none, nudge: () => undefined }
    const at = (offsetMinutes: number): AutomationSpec => ({
      trigger: { sun: 'sunset', offsetMinutes },
      conditions: [],
      actions: [{ call: 'zorbulon.dim_all', input: {} }],
      params: {},
      ...{ cooldownSeconds: 0, maxRunsPerHour: 60 },
    })
    expect(summarize(at(-1), targets)).toBe('1 minute before sunset: zorbulon dim all')
    expect(summarize(at(1), targets)).toBe('1 minute after sunset: zorbulon dim all')
    expect(summarize(at(-15), targets)).toBe('15 minutes before sunset: zorbulon dim all')
  })

  it('reads a param as a placeholder with its help cut, never as its label alone or its value (#1276)', () => {
    const none = { event: () => undefined, action: () => undefined, alert: () => undefined }
    const targets = { ...none, nudge: () => undefined }
    const glow = {
      call: 'zorbulon.glow',
      input: { lamp: { param: 'lamp' }, level: { param: 'level' } },
    }
    const params: AutomationSpec['params'] = {
      when: { type: 'time', label: 'Time', required: false, default: '23:30' },
      offset: {
        type: 'number',
        label: 'Minutes from zorb (negative is before)',
        required: false,
        default: -15,
      },
      lamp: { type: 'choice', label: 'Lamp', from: 'zorbulon.lamps', required: true },
      level: { type: 'number', label: 'Glow, 1 dim to 9 bright', required: false, default: 7 },
    }
    const spec = (trigger: AutomationSpec['trigger']): AutomationSpec => ({
      trigger,
      conditions: [],
      actions: [glow],
      params,
      ...{ cooldownSeconds: 0, maxRunsPerHour: 60 },
    })
    const atTime = summarize(spec({ at: { param: 'when' } }), targets)
    expect(atTime).toBe('At the set time: zorbulon glow (Lamp, Glow)')
    const sun = summarize(spec({ sun: 'sunset', offsetMinutes: { param: 'offset' } }), targets)
    expect(sun).toBe('Some minutes from sunset: zorbulon glow (Lamp, Glow)')
    for (const line of [atTime, sun]) {
      expect(line).not.toMatch(/23:30|-15|\b7\b|negative|bright/)
    }
  })
})

describe('availability (#159)', () => {
  const spec = (over: Partial<AutomationSpec> = {}): AutomationSpec => ({
    trigger: { event: 'zorbulon.ding' },
    conditions: [],
    actions: [{ call: 'zorbulon.glow', input: { lamp: 'lampA', minutes: 1 } }],
    params: {},
    ...{ cooldownSeconds: 0, maxRunsPerHour: 60 },
    ...over,
  })
  const ok = { owner: 'zorbulon', gone: false, missing: [], problems: [], hasLocation: true }
  const reason = (over: Partial<Parameters<typeof availability>[0]>) =>
    availability({ ...ok, spec: spec(), loaded: new Set(['zorbulon']), ...over }).reason
  it('names each of the four reasons in a plain sentence', () => {
    expect(reason({})).toBeNull()
    expect(reason({ gone: true })).toBe('Its portal no longer ships it.')
    expect(reason({ loaded: new Set() })).toBe('The "zorbulon" portal isn\'t loaded.')
    const other = spec({ actions: [{ call: 'quibbix.blink', input: {} }] })
    expect(reason({ owner: 'core', spec: other })).toBe('The "quibbix" portal isn\'t loaded.')
    const sun = 'It uses the sun, and no location is set: set one in Settings.'
    expect(reason({ spec: spec({ trigger: { sun: 'sunset' } }), hasLocation: false })).toBe(sun)
    expect(reason({ spec: spec({ conditions: [{ sun: 'down' }] }), hasLocation: false })).toBe(sun)
    expect(reason({ missing: ['lamp'] })).toBe('"lamp" needs a value.')
    expect(reason({ problems: ['input.lamp: Zorbulon-7 is wrong'] })).toBe(
      "It can't run here: check input.lamp.",
    )
  })
})

let next = 5000
async function send(t: TestApp, u: Omit<TgUpdate, 'update_id'>): Promise<void> {
  const before = t.fakeTelegram.calls.filter((c) => c.method === 'getUpdates').length
  t.fakeTelegram.push({ update_id: next++, ...u })
  await vi.waitFor(() => {
    expect(t.fakeTelegram.calls.filter((c) => c.method === 'getUpdates').length).toBeGreaterThan(
      before,
    )
  })
  await t.telegram.idle()
}
const text = (t: TestApp, words: string) =>
  send(t, {
    message: {
      message_id: next,
      chat: { id: CHAT, type: 'private' },
      text: words,
      date: Math.floor(Date.now() / 1000),
    },
  })
const press = (t: TestApp, data: string) =>
  send(t, {
    callback_query: {
      id: `cb${String(next)}`,
      data,
      message: { message_id: 1, chat: { id: CHAT, type: 'private' } },
    },
  })
const buttons = (m: SendMessage | undefined) =>
  (
    m?.reply_markup as { inline_keyboard?: { text: string; callback_data: string }[][] } | undefined
  )?.inline_keyboard?.flat() ?? []
/** What the chat sees, sent or edited in place, newest last. */
const shown = (t: TestApp): string[] =>
  t.fakeTelegram.calls.flatMap((c) =>
    c.method === 'sendMessage' || c.method === 'editMessage' ? [c.body.text] : [],
  )

describe('/automations in Telegram (#159)', () => {
  it('lists and switches by button, refuses an unavailable one with its reason, and calls no AI', async () => {
    const t = await app()
    await t.telegramStore.update({ mode: 'on', chatId: CHAT })
    await t.telegram.start()
    await vi.waitFor(() => {
      expect(t.telegram.caughtUp()).toBe(true)
    })
    const n = (await view(t)).n

    await text(t, '/automations')
    const list = t.fakeTelegram.delivered.at(-1)
    expect(list?.text).toContain(`⏸ ${String(n)}. Bell lights a lamp · not run yet`)
    // Only the title, the switch and the last outcome: no summary, no param label or value.
    expect(list?.text).not.toContain('Lamp,')
    const [on] = buttons(list)
    expect(on?.callback_data).toBe(`wb:/automations on ${String(n)}`)
    expect(new TextEncoder().encode(on?.callback_data).length).toBeLessThan(MAX_BUTTON_DATA_BYTES)

    // Its required param has no value: the press changes nothing and says why.
    await press(t, on?.callback_data ?? '')
    expect(shown(t).at(-1)).toContain('stays off: "Lamp" needs a value.')
    expect(shown(t).at(-1)).toContain("hub's Automations page")
    expect((await view(t)).on).toBe(false)

    await t.call('PATCH', '/v1/automations/zorbulon.bellGlow', {
      token: t.admin,
      body: { params: { lamp: 'lampA' } },
    })
    await press(t, on?.callback_data ?? '')
    expect(shown(t).at(-1)).toContain('✅ Bell lights a lamp is on.')
    expect((await view(t)).on).toBe(true)
    await press(t, `wb:/automations off ${String(n)}`)
    expect((await view(t)).on).toBe(false)
    expect(t.fakeAi.requests).toEqual([])
  })

  it(`lists at most ${String(MAX_LISTED)}, then points to the hub`, async () => {
    const lastRun = { at: '2026-03-20T12:00:00.000Z', outcome: 'failed' }
    const views = Array.from({ length: MAX_LISTED + 3 }, (_, n) => ({ n, title: 'Z', lastRun }))
    const door = { list: () => Promise.resolve(views) } as unknown as AutomationsDoor
    const reply = await automationsReply(door, '', 'Asia/Tokyo')
    expect(reply.buttons).toHaveLength(MAX_LISTED)
    expect(reply.text).toContain('· last run Mar 20, 2026, 9:00 PM, failed')
    expect(reply.text).toContain('…and 3 more in the hub.')
  })

  it("never cuts an emoji in half in a button's title", async () => {
    // The button's cut at 27 falls between the moon's two UTF-16 halves.
    const views = [{ n: 1, title: `${'x'.repeat(26)}🌙 at night`, on: false, lastRun: null }]
    const door = { list: () => Promise.resolve(views) } as unknown as AutomationsDoor
    const [[button] = []] = (await automationsReply(door, '', 'Asia/Tokyo')).buttons ?? []
    expect(button?.text).toBe(`✅ On: ${'x'.repeat(26)}…`)
    expect(button?.text.isWellFormed()).toBe(true)
  })
})

describe('cli automations list (#159)', () => {
  it("says why one can't run, in core's words, and nothing once it can", async () => {
    const t = await app()
    expect(formatAutomation(await view(t))).toContain(`  can't run: "Lamp" needs a value.`)
    await t.call('PATCH', '/v1/automations/zorbulon.bellGlow', {
      token: t.admin,
      body: { params: { lamp: 'lampA' } },
    })
    const ok = await view(t)
    expect(formatAutomation(ok).join('\n')).not.toContain("can't run")

    // As core would answer it: the reason from availability(), over the same problems.
    const as = (spec: AutomationSpec, problems: string[], hasLocation: boolean) => {
      const loaded = new Set(['zorbulon'])
      const why = { spec, owner: ok.owner, gone: false, missing: [], problems, loaded, hasLocation }
      return formatAutomation({ ...ok, spec, problems, ...availability(why) })
    }
    if (ok.spec === null) throw new Error('no spec')
    // No location for a sun trigger: no problem line says it, so the reason does.
    const sunset = { ...ok.spec, trigger: { sun: 'sunset' as const } }
    expect(as(sunset, [], false)).toContain(
      "  can't run: It uses the sun, and no location is set: set one in Settings.",
    )
    // A problem core found: its own line says it, once, with no "can't run" pointing at it.
    const lines = as(ok.spec, ['actions.0.input.lamp: Zorbulon-7 is wrong'], true)
    expect(lines.filter((l) => l.includes('actions.0.input.lamp'))).toEqual([
      '  ! actions.0.input.lamp: Zorbulon-7 is wrong',
    ])
    expect(lines.join('\n')).not.toContain("can't run")
  })
})
