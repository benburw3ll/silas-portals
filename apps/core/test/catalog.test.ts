import {
  defineAction,
  defineAutomation,
  defineEvent,
  defineManifest,
  defineMaster,
  definePlugin,
  implement,
  SDK_API_VERSION,
  type PluginDef,
} from '@silas/sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AutomationError } from '../src/automations/checks.ts'
import type { Catalog, PortalEntry } from '../src/catalog/service.ts'
import { pluginScope } from '../src/auth/scopes.ts'
import { testApp, type TestApp } from './helpers.ts'

// Three synthetic portals: zorbulon declares an event and actions, yolt listens to and uses
// zorbulon's with a default automation, and quux is compiled in but switched off.
const manifest = (id: string, extra: Partial<Parameters<typeof defineManifest>[0]> = {}) =>
  defineManifest({
    id,
    name: `Example ${id}`,
    version: '0.0.0',
    description: 'A synthetic portal.',
    apiVersion: SDK_API_VERSION,
    ...extra,
  })

const zorbulon: PluginDef = definePlugin({
  manifest: manifest('zorbulon', { master: defineMaster({}) }),
  events: [
    defineEvent({
      topic: 'zorbulon.level',
      description: 'The synthetic level now.',
      payload: z.object({ level: z.number() }),
    }),
  ],
  actions: [
    implement(
      defineAction({
        name: 'zorbulon.glow',
        label: 'Glow',
        description: 'Sets a synthetic lamp.',
        input: z.object({ lamp: z.string(), bright: z.number().int().min(0).max(100) }),
        output: z.object({ ok: z.boolean() }),
        mutates: false,
      }),
      () => ({ ok: true }),
    ),
    implement(
      defineAction({
        name: 'zorbulon.lamps',
        description: 'The synthetic lamps.',
        input: z.object({}),
        output: z.object({ choices: z.array(z.object({ id: z.string(), label: z.string() })) }),
        mutates: false,
        tool: false,
      }),
      () => ({ choices: [{ id: 'lamp-1', label: 'Lamp one' }] }),
    ),
    implement(
      defineAction({
        name: 'zorbulon.signIn',
        description: 'A synthetic sign-in.',
        input: z.object({ code: z.string() }),
        output: z.object({ ok: z.boolean() }),
        mutates: true,
        tool: false,
        automatable: false,
      }),
      () => ({ ok: true }),
    ),
  ],
})

const yolt: PluginDef = definePlugin({
  manifest: manifest('yolt', {
    listens: ['zorbulon.level'],
    uses: ['zorbulon.glow', 'zorbulon.lamps'],
  }),
  automations: [
    defineAutomation({
      id: 'yolt.dim',
      title: 'Dim at night',
      description: 'Dims a synthetic lamp when the level rises at night.',
      spec: {
        trigger: { event: 'zorbulon.level' },
        conditions: [{ between: [{ param: 'from' }, '06:00'] }],
        actions: [{ call: 'zorbulon.glow', input: { lamp: { param: 'lamp' }, bright: 10 } }],
        params: {
          lamp: { type: 'choice', label: 'Lamp', from: 'zorbulon.lamps', default: 'lamp-1' },
          from: { type: 'time', label: 'From', default: '22:00' },
        },
      },
    }),
  ],
})

const quux: PluginDef = definePlugin({
  manifest: manifest('quux', { uses: ['zorbulon.glow'] }),
  events: [
    defineEvent({
      topic: 'quux.tick',
      description: 'A synthetic tick.',
      payload: z.object({ n: z.number() }),
    }),
  ],
  actions: [
    implement(
      defineAction({
        name: 'quux.poke',
        description: 'A synthetic poke.',
        input: z.object({}),
        output: z.object({}),
        mutates: true,
        automatable: true,
      }),
      () => ({}),
    ),
  ],
  automations: [
    defineAutomation({
      id: 'quux.morning',
      title: 'Morning poke',
      description: 'Pokes at a set time.',
      spec: {
        trigger: { at: { param: 'when' } },
        actions: [{ call: 'quux.poke' }],
        params: { when: { type: 'time', label: 'When', default: '07:00' } },
      },
    }),
  ],
})

let t: TestApp | undefined
afterEach(() => t?.db.close())

const start = async () => {
  t = await testApp({ plugins: [zorbulon, yolt], off: [quux], automations: true })
  return t
}
const read = async (app: TestApp, token: string) => {
  const r = await app.call('GET', '/v1/catalog', { token })
  expect(r.status).toBe(200)
  return (await r.json()) as Catalog
}
const portal = (c: Catalog, id: string): PortalEntry => {
  const p = c.portals.find((x) => x.id === id)
  if (p === undefined) throw new Error(`no portal ${id}`)
  return p
}

describe('the catalog (#291)', () => {
  it("lists three portals' events, actions with may, uses, listens and defaults; the off one too", async () => {
    const app = await start()
    // The owner makes one action "ask"; their value for a default's param shows as its value.
    const may = await app.call('PATCH', '/v1/masters/zorbulon', {
      token: app.admin,
      body: { may: { 'zorbulon.glow': 'ask' } },
    })
    expect(may.status).toBe(200)
    await app.automations?.edit('yolt.dim', { params: { from: '21:30' } })

    const c = await read(app, app.admin)
    expect(c.portals.map((p) => p.id)).toEqual(['quux', 'yolt', 'zorbulon'])

    const z1 = portal(c, 'zorbulon')
    expect(z1).toMatchObject({ on: true, state: 'ready', uses: [], listens: [], automations: [] })
    expect(z1.events.map((e) => [e.topic, e.description])).toEqual([
      ['zorbulon.level', 'The synthetic level now.'],
    ])
    expect(z1.events[0]?.payload).toMatchObject({ properties: { level: { type: 'number' } } })
    expect(c.coreEvents.map((e) => e.topic)).toEqual([
      'core.alertAnswered',
      'core.sceneChanged',
      'core.nudgeStarted',
      'core.nudgeEnded',
      'core.nudgeDodged',
      'core.lockPauseChanged',
    ])
    expect(z1.actions.map((a) => [a.name, a.automatable, a.may])).toEqual([
      ['zorbulon.glow', true, 'ask'],
      ['zorbulon.lamps', true, null],
      ['zorbulon.signIn', false, null],
    ])
    expect(z1.actions[0]).toMatchObject({ label: 'Glow', mutates: false, tool: true })
    expect(z1.actions[0]?.input).toMatchObject({ required: ['lamp', 'bright'] })

    expect(portal(c, 'yolt')).toMatchObject({
      on: true,
      state: 'ready',
      uses: ['zorbulon.glow', 'zorbulon.lamps'],
      listens: ['zorbulon.level'],
      automations: [
        {
          id: 'yolt.dim',
          title: 'Dim at night',
          source: 'default',
          on: false,
          params: [
            { name: 'from', type: 'time', label: 'From', value: '21:30' },
            { name: 'lamp', type: 'choice', label: 'Lamp', value: 'lamp-1' },
          ],
        },
      ],
    })

    // Off: listed with its declarations, no may, and nothing of it automatable here.
    const q = portal(c, 'quux')
    expect(q).toMatchObject({ on: false, state: 'off', uses: ['zorbulon.glow'] })
    expect(q.events.map((e) => e.topic)).toEqual(['quux.tick'])
    expect(q.actions).toEqual([
      expect.objectContaining({ name: 'quux.poke', automatable: false, may: null }),
    ])
    expect(q.automations).toEqual([
      expect.objectContaining({
        id: 'quux.morning',
        on: false,
        params: [{ name: 'when', type: 'time', label: 'When', value: '07:00' }],
      }),
    ])

    expect(c.automation.triggers.map((k) => k.kind)).toContain('sun')
  })

  it('the engine refuses a spec naming an action the catalog lists as not automatable', async () => {
    const app = await start()
    const c = await read(app, app.admin)
    const refused = [...portal(c, 'zorbulon').actions, ...portal(c, 'quux').actions].filter(
      (a) => !a.automatable,
    )
    expect(refused.map((a) => a.name)).toEqual(['zorbulon.signIn', 'quux.poke'])
    for (const a of refused) {
      const made = app.automations?.create({
        slug: 'tryIt',
        title: 'Try it',
        spec: { trigger: { event: 'zorbulon.level' }, actions: [{ call: a.name, input: {} }] },
      })
      await expect(made).rejects.toThrow(AutomationError)
      await expect(made).rejects.toMatchObject({ problems: [`actions.0.call: ${a.reason ?? ''}`] })
    }
    // And the other way: one it lists as automatable saves.
    const ok = await app.automations?.create({
      slug: 'glowIt',
      title: 'Glow it',
      spec: {
        trigger: { event: 'zorbulon.level' },
        actions: [{ call: 'zorbulon.glow', input: { lamp: 'lamp-1', bright: 5 } }],
      },
    })
    expect(ok?.problems).toEqual([])
  })

  it('GET /v1/catalog: 403 without admin or catalog, 200 with either', async () => {
    const app = await start()
    const plugin = await app.tokens.create('w', [pluginScope('zorbulon'), 'plugin:*'])
    expect((await app.call('GET', '/v1/catalog', { token: plugin.token })).status).toBe(403)
    const reader = await app.tokens.create('r', ['catalog'])
    await read(app, reader.token)
    await read(app, app.admin)
    // No other admin or plugin route takes the catalog scope.
    for (const path of ['/v1/actions/zorbulon.glow', '/v1/automations', '/v1/masters']) {
      const method = path.startsWith('/v1/actions/') ? 'POST' : 'GET'
      const r = await app.call(method, path, {
        token: reader.token,
        body: method === 'POST' ? {} : undefined,
      })
      expect(r.status, path).toBe(403)
    }
  })
})
