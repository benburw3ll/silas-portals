// The shapes automations stand on (#109): the sun, the owner's location, core.alertAnswered and
// the registry's checks of a portal's defaults. Synthetic places and names only.
import {
  defineAction,
  defineAlert,
  defineAutomation,
  defineManifest,
  definePlugin,
  implement,
  namedEventProblems,
  SDK_API_VERSION,
  type PluginDef,
} from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { sunIsUp, sunTimes } from '../src/automations/sun.ts'
import { readCondition } from '../src/automations/when.ts'
import type { BusEvent } from '../src/events/bus.ts'
import { ALERT_ANSWERED } from '../src/events/core-events.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import { inTimeRange } from '../src/time.ts'
import { testApp } from './helpers.ts'

const minutesFrom = (at: Date | null, iso: string): number =>
  Math.abs((at?.getTime() ?? NaN) - Date.parse(iso)) / 60_000

describe('the sun', () => {
  it('rises and sets within a few minutes of the known times at synthetic places', () => {
    // On the equator at the prime meridian, at the March equinox: about 06:04 and 18:11 UTC.
    const equator = sunTimes('2026-03-20', { lat: 0, lon: 0 })
    expect(minutesFrom(equator.sunrise, '2026-03-20T06:04:00Z')).toBeLessThan(3)
    expect(minutesFrom(equator.sunset, '2026-03-20T18:11:00Z')).toBeLessThan(3)
    // 45° N 90° W at the June solstice: about 10:13 and 01:50 UTC (the next UTC day).
    const north = sunTimes('2026-06-21', { lat: 45, lon: -90 })
    expect(minutesFrom(north.sunrise, '2026-06-21T10:13:00Z')).toBeLessThan(3)
    expect(minutesFrom(north.sunset, '2026-06-22T01:50:00Z')).toBeLessThan(3)
    // Past the Arctic Circle in December it never rises.
    expect(sunTimes('2026-12-21', { lat: 80, lon: 0 }).polar).toBe('night')
  })

  it('is up between them, in the owner’s day', () => {
    const at = { lat: 0, lon: 0 }
    expect(sunIsUp(new Date('2026-03-20T12:00:00Z'), at, 'UTC')).toBe(true)
    expect(sunIsUp(new Date('2026-03-20T19:00:00Z'), at, 'UTC')).toBe(false)
    expect(sunIsUp(new Date('2026-03-20T05:00:00Z'), at, 'UTC')).toBe(false)
  })
})

describe('a time range condition', () => {
  const read = (
    between: [string | { param: string }, string | { param: string }],
    iso: string,
    values: Record<string, unknown> = {},
  ) =>
    readCondition(
      { between },
      { now: new Date(iso), timeZone: 'UTC', location: null, values, latest: () => undefined },
    )
  const holds = (between: [string, string], iso: string): boolean => read(between, iso).holds

  it('never holds for the same two times, and says why', () => {
    // A rule saved with them never ran: it must not start running by itself.
    const why = 'the two times are the same: the range is empty'
    expect(read(['08:00', '08:00'], '2026-03-20T12:00:00Z')).toMatchObject({ holds: false, why })
    expect(holds(['08:00', '08:00'], '2026-03-20T08:00:00Z')).toBe(false)
    expect(holds(['00:00', '00:00'], '2026-03-20T03:00:00Z')).toBe(false)
    // Two params that come to the same time, too.
    const params = { from: '21:30', to: '21:30' }
    expect(
      read([{ param: 'from' }, { param: 'to' }], '2026-03-20T21:45:00Z', params),
    ).toMatchObject({ holds: false, why })
    // Quiet hours (`inTimeRange`) read the same pair as the whole day; a rule does not.
    expect(
      inTimeRange({ start: '08:00', end: '08:00' }, new Date('2026-03-20T12:00:00Z'), 'UTC'),
    ).toBe(true)
    // A range in one day, and one past midnight, read as before: the end is not in it.
    expect(holds(['08:00', '09:00'], '2026-03-20T08:59:00Z')).toBe(true)
    expect(holds(['08:00', '09:00'], '2026-03-20T09:00:00Z')).toBe(false)
    expect(holds(['22:00', '06:00'], '2026-03-20T23:00:00Z')).toBe(true)
    expect(holds(['22:00', '06:00'], '2026-03-20T06:00:00Z')).toBe(false)
  })
})

describe('the owner’s location', () => {
  it('is rounded to one decimal place, and only admins see it', async () => {
    const t = await testApp()
    const patched = await t.call('PATCH', '/v1/profile', {
      token: t.admin,
      body: { location: { lat: 12.3456, lon: -45.6789 } },
    })
    expect(patched.status).toBe(200)
    expect(t.profile.get().location).toEqual({ lat: 12.3, lon: -45.7 })
    const reader = (await t.tokens.create('widget', ['plugin:example'])).token
    const seen = (await (await t.call('GET', '/v1/profile', { token: reader })).json()) as {
      profile: Record<string, unknown>
    }
    expect(seen.profile).not.toHaveProperty('location')
    const bad = await t.call('PATCH', '/v1/profile', {
      token: t.admin,
      body: { location: { lat: 91, lon: 0 } },
    })
    expect(bad.status).toBe(400)
  })
})

const ping = defineAlert({
  name: 'zorbulon.ping',
  title: 'Ping',
  description: 'A synthetic alert.',
  options: z.object({}),
  onButton: () => ({ text: 'Done.', resolve: true }),
})
const raise = defineAction({
  name: 'zorbulon.raise',
  description: 'Raises the ping.',
  input: z.object({}),
  output: z.object({ status: z.string() }),
})
const signIn = defineAction({
  name: 'zorbulon.signIn',
  description: 'A synthetic sign-in.',
  input: z.object({}),
  output: z.object({ ok: z.boolean() }),
  automatable: false,
})

const zorbulon = (extra: Partial<Parameters<typeof definePlugin>[0]> = {}): PluginDef =>
  definePlugin({
    manifest: defineManifest({
      id: 'zorbulon',
      name: 'Example Portal',
      version: '0.0.0',
      description: 'A synthetic portal.',
      apiVersion: SDK_API_VERSION,
    }),
    alerts: [ping],
    ...extra,
    actions: [
      implement(raise, async (_input, ctx) => ({
        status: await ctx.alerts.raise(ping, 'k1', {
          text: 'Ping?',
          buttons: [[{ text: 'OK', id: 'ok' }]],
        }),
      })),
      implement(signIn, () => ({ ok: true })),
    ],
  })

describe('core.alertAnswered', () => {
  it('is a named event, published after a press with the alert and button only', async () => {
    expect(namedEventProblems(ALERT_ANSWERED)).toEqual([])
    const t = await testApp({ plugins: [zorbulon()] })
    await t.telegramStore.update({ mode: 'on', chatId: 4242 })
    const seen: BusEvent[] = []
    t.bus.subscribe(['core.alertAnswered'], (e) => seen.push(e))
    expect(await t.host.call('zorbulon.raise', {})).toMatchObject({ ok: true })
    await t.alerts.press(4242, undefined, 'wa:1:ok', new AbortController().signal)
    expect(seen).toHaveLength(1)
    expect(seen[0]?.payload).toEqual({
      alert: 'zorbulon.ping',
      button: 'ok',
      at: expect.any(String) as unknown,
    })
    expect(t.bus.retainedFor(['core.*'])).toEqual([])
  })
})

describe('a portal’s default automations', () => {
  const auto = (spec: Parameters<typeof defineAutomation>[0]['spec'], id = 'zorbulon.auto') =>
    defineAutomation({ id, title: 'Auto', description: 'A synthetic default.', spec })

  it('name only its own events, alerts and actions, or its listens and uses', () => {
    const fine = auto({
      trigger: { answer: { alert: 'zorbulon.ping', button: 'ok' } },
      actions: [{ call: 'zorbulon.raise' }],
    })
    expect(new PluginRegistry([zorbulon({ automations: [fine] })]).automations).toHaveLength(1)
    // Core's own events count once the manifest listens to them.
    const onAnswer = auto({
      trigger: { event: 'core.alertAnswered' },
      actions: [{ alert: { text: 'x' } }],
    })
    const listening = zorbulon({ automations: [onAnswer] })
    const manifest = { ...listening.manifest, listens: ['core.alertAnswered'] }
    expect(new PluginRegistry([{ ...listening, manifest }]).automations).toHaveLength(1)
    expect(() => new PluginRegistry([listening])).toThrow(/"listens" first/)
    const cases: [PluginDef['automations'][number], RegExp][] = [
      [
        auto({ trigger: { at: '07:00' }, actions: [{ call: 'zorbulon.raise' }] }, 'other.x'),
        /start with "zorbulon\."/,
      ],
      [
        auto({ trigger: { event: 'glowlamp.changed' }, actions: [{ call: 'zorbulon.raise' }] }),
        /trigger\.event: add "glowlamp\.changed" to the manifest's "listens"/,
      ],
      [
        auto({ trigger: { at: '07:00' }, actions: [{ call: 'glowlamp.allOff' }] }),
        /actions\.0\.call: add "glowlamp\.allOff" to the manifest's "uses"/,
      ],
      [
        auto({ trigger: { at: '07:00' }, actions: [{ call: 'zorbulon.nothing' }] }),
        /isn't its action/,
      ],
      [
        auto({ trigger: { at: '07:00' }, actions: [{ call: 'zorbulon.signIn' }] }),
        /actions\.0\.call: "zorbulon\.signIn" is marked automatable: false/,
      ],
      [
        auto({ trigger: { event: 'zorbulon.ding' }, actions: [{ call: 'zorbulon.raise' }] }),
        /trigger\.event: "zorbulon\.ding" isn't its event/,
      ],
      [
        auto({
          trigger: { answer: { alert: 'glowlamp.warn' } },
          actions: [{ alert: { text: 'x' } }],
        }),
        /trigger\.answer\.alert: "glowlamp\.warn" isn't one of its alerts/,
      ],
    ]
    for (const [def, problem] of cases) {
      expect(() => new PluginRegistry([zorbulon({ automations: [def] })])).toThrow(problem)
    }
  })
})
