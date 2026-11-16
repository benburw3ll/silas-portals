// The automations engine (#109), against a synthetic portal, a fake clock, a synthetic location
// and the fake AI client. Each test is one of the issue's "Done when" items.
import {
  ActionError,
  defineAction,
  defineAutomation,
  defineEvent,
  defineManifest,
  definePlugin,
  EventId,
  implement,
  SDK_API_VERSION,
  type AutomationDef,
  type PluginDef,
} from '@silas/sdk'
import { pino } from 'pino'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AutomationEngine } from '../src/automations/engine.ts'
import { sunTimes } from '../src/automations/sun.ts'
import { freshCause } from '../src/events/cause.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import { testApp, type TestApp } from './helpers.ts'

const ding = defineEvent({
  topic: 'zorbulon.ding',
  description: 'The synthetic bell rang.',
  payload: z.object({ bell: EventId }),
  retain: false,
})
const level = defineEvent({
  topic: 'zorbulon.level',
  description: 'The synthetic level now.',
  payload: z.object({ level: z.number() }),
})
const glow = defineAction({
  name: 'zorbulon.glow',
  description: 'Sets a synthetic lamp.',
  input: z.object({ lamp: EventId, bright: z.number().int().min(0).max(100) }),
  output: z.object({ ok: z.boolean() }),
  // A read: a write needs the owner's "may: auto" until #143's OK flow (the host answers needs_ok).
  mutates: false,
})
const signIn = defineAction({
  name: 'zorbulon.signIn',
  description: 'A synthetic sign-in.',
  input: z.object({ secret: z.string() }),
  output: z.object({ ok: z.boolean() }),
  mutates: true,
  automatable: false,
})

/** What zorbulon.glow was called with, and what its ctx.ai answered. */
const glows: { lamp: string; bright: number; ai: string }[] = []

function zorbulon(automations: AutomationDef[] = []): PluginDef {
  return definePlugin({
    manifest: defineManifest({
      id: 'zorbulon',
      name: 'Example Portal',
      version: '0.0.0',
      description: 'A synthetic portal.',
      apiVersion: SDK_API_VERSION,
    }),
    events: [ding, level],
    actions: [
      implement(glow, async ({ lamp, bright }, ctx) => {
        let ai = 'answered'
        try {
          await ctx.ai.ask({ prompt: 'Zorbulon?', model: 'haiku', maxTokens: 10 } as never)
        } catch (err) {
          ai = err instanceof ActionError ? err.code : 'threw'
        }
        glows.push({ lamp, bright, ai })
        return { ok: true }
      }),
      implement(signIn, () => ({ ok: true })),
    ],
    automations,
  })
}

let clock = new Date('2026-03-20T07:00:00.000Z')
const now = () => clock

async function app(
  plugins: PluginDef[] = [zorbulon()],
): Promise<TestApp & { engine: AutomationEngine }> {
  glows.length = 0
  const t = await testApp({ plugins, now, automations: true })
  if (t.automations === undefined) throw new Error('no engine')
  return { ...t, engine: t.automations }
}

const settle = async (t: TestApp) => {
  await t.delivery?.idle()
  await t.automations?.idle()
}

const create = (t: TestApp, body: unknown) =>
  t.call('POST', '/v1/automations', { token: t.admin, body })

describe('an owner-made automation (#109)', () => {
  it('runs once per matching event when its latest-value condition holds, with no AI call', async () => {
    clock = new Date('2026-03-20T07:00:00.000Z')
    const t = await app()
    const res = await create(t, {
      slug: 'bellGlow',
      title: 'Bell glow',
      on: true,
      spec: {
        trigger: { event: 'zorbulon.ding' },
        conditions: [
          { latest: 'zorbulon.level', path: 'level', op: 'gt', value: 5, maxAgeMinutes: 10 },
        ],
        actions: [{ call: 'zorbulon.glow', input: { lamp: 'porch', bright: { param: 'bright' } } }],
        params: { bright: { type: 'number', label: 'Brightness', min: 0, max: 100, default: 40 } },
        // Two bells in the same fake second both run: no cooldown (#158).
        cooldownSeconds: 0,
      },
    })
    expect(res.status).toBe(201)
    const bell = () => t.bus.publish('zorbulon.ding', { bell: 'front' }, { retain: false })

    // No value since start: the safe side, it doesn't fire.
    bell()
    await settle(t)
    t.bus.publish('zorbulon.level', { level: 3 }, { retain: true })
    bell()
    await settle(t)
    expect(glows).toEqual([])

    t.bus.publish('zorbulon.level', { level: 8 }, { retain: true })
    bell()
    await settle(t)
    bell()
    await settle(t)
    expect(glows).toEqual([
      { lamp: 'porch', bright: 40, ai: 'no_ai' },
      { lamp: 'porch', bright: 40, ai: 'no_ai' },
    ])

    // Eleven minutes on, the value is too old: no run.
    clock = new Date(clock.getTime() + 11 * 60_000)
    bell()
    await settle(t)
    expect(glows).toHaveLength(2)
    expect(t.fakeAi.requests).toEqual([])

    // A write waits for the owner's OK (`may: ask`), even when the event came from a click.
    const write = await t.host.call(
      'zorbulon.signIn',
      { secret: 'x' },
      { caller: { kind: 'automation', id: 'core.bellGlow' }, cause: freshCause('http') },
    )
    expect(write).toMatchObject({ ok: false, error: 'needs_ok' })
  })

  it('reads no condition from a retained topic dropped from the bus (ADR-0036)', async () => {
    const t = await app()
    const spec = {
      trigger: { event: 'zorbulon.ding' },
      conditions: [{ latest: 'zorbulon.level', path: 'level', op: 'gt', value: 5 }],
      actions: [{ call: 'zorbulon.glow', input: { lamp: 'porch', bright: 40 } }],
      cooldownSeconds: 0,
    }
    expect((await create(t, { slug: 'dropped', title: 'Dropped', on: true, spec })).status).toBe(
      201,
    )
    const bell = () => t.bus.publish('zorbulon.ding', { bell: 'front' }, { retain: false })
    t.bus.publish('zorbulon.level', { level: 8 }, { retain: true })
    bell()
    await settle(t)
    expect(glows).toHaveLength(1)
    t.bus.dropRetained('zorbulon.level')
    bell()
    await settle(t)
    expect(glows).toHaveLength(1)
  })
})

describe('time triggers (#109)', () => {
  it('fire a schedule and a sunset in the right minute, skip a missed time, and never the sun with no location', async () => {
    clock = new Date('2026-03-20T07:00:00.000Z')
    const t = await app()
    await t.profile.update({ location: { lat: 0, lon: 0 } })
    const glowAt = (lamp: string) => [{ call: 'zorbulon.glow', input: { lamp, bright: 10 } }]
    for (const [slug, trigger] of [
      ['morning', { schedule: '30 7 * * *' }],
      ['dusk', { sun: 'sunset' }],
    ] as const) {
      const res = await create(t, {
        slug,
        title: slug,
        on: true,
        spec: { trigger, actions: glowAt(slug) },
      })
      expect(res.status).toBe(201)
    }
    const tick = async (iso: string) => {
      clock = new Date(iso)
      await t.engine.tick(clock)
      await settle(t)
      return glows.map((g) => g.lamp)
    }
    expect(await tick('2026-03-20T07:29:00Z')).toEqual([])
    expect(await tick('2026-03-20T07:30:00Z')).toEqual(['morning'])
    expect(await tick('2026-03-20T07:31:00Z')).toEqual(['morning'])

    const sunset = sunTimes('2026-03-20', { lat: 0, lon: 0 }).sunset?.getTime() ?? 0
    const minute = Math.floor(sunset / 60_000) * 60_000
    expect(await tick(new Date(minute).toISOString())).toEqual(['morning'])
    expect(await tick(new Date(minute + 60_000).toISOString())).toEqual(['morning', 'dusk'])

    // The PC slept through the next morning: 07:30 is missed by five minutes, so it's skipped.
    expect(await tick('2026-03-21T07:35:00Z')).toEqual(['morning', 'dusk'])
    expect(await tick('2026-03-22T07:30:00Z')).toEqual(['morning', 'dusk', 'morning'])

    // With no location, sunset never fires.
    await t.profile.update({ location: null })
    const next = sunTimes('2026-03-22', { lat: 0, lon: 0 }).sunset?.getTime() ?? 0
    const nextMinute = Math.floor(next / 60_000) * 60_000
    expect(await tick(new Date(nextMinute).toISOString())).toHaveLength(3)
    expect(await tick(new Date(nextMinute + 60_000).toISOString())).toHaveLength(3)

    // Times are read in the owner's zone: 07:30 at UTC-6 is 13:30 UTC.
    await t.profile.update({ timeZone: 'Etc/GMT+6' })
    expect(await tick('2026-03-23T07:30:00Z')).toHaveLength(3)
    expect(await tick('2026-03-23T13:30:00Z')).toEqual(['morning', 'dusk', 'morning', 'morning'])
  })
})

describe('saving an automation (#109)', () => {
  it('refuses an unknown action, an input that does not fit, a bad path and an automatable: false action, naming the field', async () => {
    const t = await app()
    const problems = async (spec: unknown) => {
      const res = await create(t, { slug: 'nope', title: 'Nope', spec })
      expect(res.status).toBe(400)
      return ((await res.json()) as { problems: string[] }).problems
    }
    const at = { at: '07:00' }
    expect(await problems({ trigger: at, actions: [{ call: 'zorbulon.nothing' }] })).toEqual([
      'actions.0.call: no action "zorbulon.nothing" runs here',
    ])
    expect(
      await problems({
        trigger: at,
        actions: [{ call: 'zorbulon.glow', input: { lamp: 'porch', bright: 500 } }],
      }),
    ).toEqual([expect.stringMatching(/^actions\.0\.input\.bright: /) as unknown])
    expect(
      await problems({
        trigger: { event: 'zorbulon.ding' },
        conditions: [{ latest: 'zorbulon.level', path: 'nope', op: 'eq', value: 1 }],
        actions: [{ alert: { text: 'Rang.' } }],
      }),
    ).toEqual(['conditions.0.path: "nope" isn\'t in "zorbulon.level"\'s payload'])
    expect(
      await problems({
        trigger: at,
        actions: [{ call: 'zorbulon.signIn', input: { secret: 'x' } }],
      }),
    ).toEqual(['actions.0.call: "zorbulon.signIn" is marked automatable: false'])
    expect(
      await problems({
        trigger: at,
        actions: [{ call: 'assistant.ask' }, { call: 'core.backup' }],
      }),
    ).toEqual([
      'actions.0.call: "assistant.ask" is core\'s or Silas\'s own',
      'actions.1.call: "core.backup" is core\'s or Silas\'s own',
    ])
    // Nothing was saved, and nobody but an admin reaches the API.
    expect((await t.engine.list()).length).toBe(0)
    const widget = (await t.tokens.create('widget', ['plugin:zorbulon'])).token
    expect((await t.call('GET', '/v1/automations', { token: widget })).status).toBe(403)
  })
})

describe("a portal's default (#109)", () => {
  const nightGlow = (spec: Parameters<typeof defineAutomation>[0]['spec']) =>
    defineAutomation({
      id: 'zorbulon.nightGlow',
      title: 'Night glow',
      description: 'Synthetic.',
      spec,
    })
  const v1 = nightGlow({
    trigger: { at: { param: 'when' } },
    actions: [{ call: 'zorbulon.glow', input: { lamp: 'porch', bright: { param: 'bright' } } }],
    params: {
      when: { type: 'time', label: 'When' },
      bright: { type: 'number', label: 'Brightness', min: 0, max: 100, default: 40 },
    },
  })

  it('keeps its switch and params across a restart and a change to its spec in code', async () => {
    const t = await app([zorbulon([v1])])
    expect(await t.engine.get('zorbulon.nightGlow')).toMatchObject({ on: false, source: 'default' })
    // Off until its required param is set.
    const early = await t.call('PATCH', '/v1/automations/zorbulon.nightGlow', {
      token: t.admin,
      body: { on: true },
    })
    expect(early.status).toBe(400)
    const set = await t.call('PATCH', '/v1/automations/zorbulon.nightGlow', {
      token: t.admin,
      body: { on: true, params: { when: '22:00', bright: 70 } },
    })
    expect(set.status).toBe(200)
    expect(
      (await t.call('DELETE', '/v1/automations/zorbulon.nightGlow', { token: t.admin })).status,
    ).toBe(409)

    const restart = async (defs: AutomationDef[]) => {
      const engine = new AutomationEngine({
        db: t.db,
        registry: new PluginRegistry([zorbulon(defs)]),
        host: t.host,
        alerts: t.alerts,
        bus: t.bus,
        profile: () => t.profile.get(),
        log: pino({ level: 'silent' }),
        now,
      })
      if (t.delivery === undefined) throw new Error('no delivery')
      await engine.start(t.delivery)
      const view = await engine.get('zorbulon.nightGlow')
      engine.stop()
      return view
    }
    // The same code: everything kept.
    expect(await restart([v1])).toMatchObject({ on: true, params: { when: '22:00', bright: 70 } })
    // A new spec where 70 no longer fits: the switch and `when` stay, brightness falls back.
    const v2 = nightGlow({
      ...v1.spec,
      params: {
        ...v1.spec.params,
        bright: { type: 'number', label: 'Brightness', max: 60, default: 40 },
      },
    })
    expect(await restart([v2])).toMatchObject({
      on: true,
      params: { when: '22:00' },
      values: { when: '22:00', bright: 40 },
      spec: { params: { bright: { max: 60 } } },
    })
    // A new required param with no value switches it off.
    const v3 = nightGlow({
      ...v2.spec,
      params: { ...v2.spec.params, level: { type: 'number', label: 'Level' } },
    })
    expect(await restart([v3])).toMatchObject({ on: false, params: { when: '22:00' } })
    // Dropped from code: kept, off and marked gone.
    expect(await restart([])).toMatchObject({ on: false, gone: true })
  })
})
