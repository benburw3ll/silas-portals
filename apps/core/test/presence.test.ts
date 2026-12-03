// The Presence sense in core (#508, ADR-0036): its pause, delete, settings and "what is kept" are
// the owner's alone (no automation, portal or nudge reaches them, the widget does), and an
// automation can read its retained state as a condition. Places, items and the location fix are
// gone (#1409): an automation saved on one is reported broken, and Silas has no tool for them.
import { AutomationSpec, defineAutomation } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import examplePlugin from '../../../plugins/example/server/index.ts'
import presence from '../../../plugins/presence/server/index.ts'
import { toolGroups } from '../src/assistant/prompt.ts'
import { AutomationStore } from '../src/automations/store.ts'
import { freshCause } from '../src/events/cause.ts'
import type { Caller } from '../src/plugins/host.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import { testApp } from './helpers.ts'

const WHILE_HOME = { latest: 'presence.state', path: 'home', op: 'eq', value: true } as const

describe('the Presence sense', () => {
  it("keeps pause, resume, delete, settings and what is kept to the owner's widget", async () => {
    const t = await testApp({ plugins: [examplePlugin, presence] })
    const owners: [string, object][] = [
      ['presence.setPaused', { paused: false }],
      ['presence.setSettings', { awayAfterMinutes: 5 }],
      ['presence.forget', {}],
      ['presence.kept', {}],
      // The search for the phone (#1405); a start isn't pressed here, so nothing sweeps.
      ['presence.searchStatus', {}],
    ]
    const others: Caller[] = [
      { kind: 'automation', id: 'auto-test' },
      { kind: 'nudge', id: 'example.zorbulon' },
      { kind: 'plugin', id: 'example' },
    ]
    for (const [name, input] of owners) {
      for (const caller of others) {
        // Even in a chain the owner started: another portal's call is still not the owner's.
        const outcome = await t.host.call(name, input, { caller, cause: freshCause('http') })
        expect(outcome, `${name} from ${caller.kind}`).toMatchObject({
          ok: false,
          error: 'not_allowed',
        })
      }
      // The widget's call, from the owner's hub.
      expect(await t.host.call(name, input), name).toMatchObject({ ok: true })
    }
  })

  it("keeps Play sound and the Apple devices to the owner's press: no Silas tool, no other caller", async () => {
    const t = await testApp({ plugins: [examplePlugin, presence] })
    const input = { deviceId: 'device-a' }
    for (const caller of [
      { kind: 'automation', id: 'auto-test' },
      { kind: 'nudge', id: 'example.zorbulon' },
      { kind: 'plugin', id: 'example' },
    ] as const) {
      const outcome = await t.host.call('presence.playSound', input, {
        caller,
        cause: freshCause('http'),
      })
      expect(outcome, caller.kind).toMatchObject({ ok: false, error: 'not_allowed' })
      // Nor may another caller name or remove a device that means home.
      for (const name of ['presence.searchKeep', 'presence.removeDevice']) {
        const named = await t.host.call(
          name,
          { id: 'Phone' },
          { caller, cause: freshCause('http') },
        )
        expect(named, `${name} from ${caller.kind}`).toMatchObject({
          ok: false,
          error: 'not_allowed',
        })
      }
    }
    // Silas never gets it as a tool, and its may is never.
    expect(t.host.action('presence.playSound')?.contract.tool).toBe(false)
    expect(await t.host.mayFor('presence.playSound')).toBe('never')
    // The owner's press, signed out: refused before any helper is asked; the list is empty.
    expect(await t.host.call('presence.playSound', input)).toMatchObject({
      ok: false,
      error: 'signed_out',
    })
    expect(await t.host.call('presence.appleDevices', {})).toMatchObject({
      ok: true,
      output: { devices: [], readAt: null, failed: null },
    })
    await t.host.call('presence.setPaused', { paused: true })
    expect(await t.host.call('presence.playSound', input)).toMatchObject({
      ok: false,
      error: 'paused',
    })
  })

  it('takes a condition on presence.state, as the registry and the hub check it', async () => {
    const spec = {
      trigger: { event: 'presence.arrived' },
      conditions: [WHILE_HOME],
      actions: [{ call: 'presence.status' }],
    }
    const shipped = defineAutomation({
      id: 'presence.whileHome',
      title: 'While home',
      description: 'A test of the condition only.',
      spec,
    })
    expect(() => new PluginRegistry([{ ...presence, automations: [shipped] }])).not.toThrow()
    const t = await testApp({ plugins: [presence], automations: true })
    const res = await t.call('POST', '/v1/automations', {
      token: t.admin,
      body: { slug: 'whileHome', title: 'While home', on: false, spec },
    })
    expect(res.status).toBe(201)
    const wrong = await t.call('POST', '/v1/automations', {
      token: t.admin,
      body: {
        slug: 'wrongPath',
        title: 'Wrong path',
        on: false,
        spec: { ...spec, conditions: [{ ...WHILE_HOME, path: 'address' }] },
      },
    })
    expect(wrong.status).toBe(400)
    expect(await wrong.text()).toContain('conditions.0.path')
  })

  it('gives Silas no tool for a place, an item or a fix: home or away is its one read', async () => {
    const t = await testApp({ plugins: [examplePlugin, presence] })
    const tools = toolGroups({
      plugins: t.host.registry.plugins,
      actions: t.host.actions(),
      settings: t.assistant.store.get(),
    }).flatMap((g) => g.tools.map((x) => x.action))
    expect(tools).not.toContain('presence.fix')
    expect(tools.filter((name) => name.startsWith('presence.'))).toEqual(['presence.status'])
    expect(t.host.action('presence.fix')).toBeUndefined()
  })

  it('reports an automation saved on presence.atPlace broken, and runs the others (#1409)', async () => {
    const t = await testApp({ plugins: [examplePlugin, presence], automations: true })
    const store = new AutomationStore(t.db)
    const saved = (id: string, event: string) =>
      store.insert({
        id,
        owner: 'core',
        source: 'owner',
        title: `Example ${id}`,
        description: '',
        spec: AutomationSpec.parse({ trigger: { event }, actions: [{ call: 'presence.status' }] }),
        params: {},
        on: true,
        at: new Date(),
      })
    // Saved before places left Presence: its trigger names an event no portal sends any more.
    await saved('core.atPlace', 'presence.atPlace')
    await saved('core.onArrival', 'presence.arrived')
    const engine = t.automations
    if (engine === undefined) throw new Error('no engine')
    await engine.reload()

    const views = await engine.list()
    const broken = views.find((v) => v.id === 'core.atPlace')
    expect(broken?.available).toBe(false)
    expect(broken?.problems).toContain('trigger.event: no event "presence.atPlace" runs here')
    expect(views.find((v) => v.id === 'core.onArrival')?.problems).toEqual([])

    t.bus.publish('presence.arrived', { at: new Date().toISOString() }, { retain: false })
    await t.delivery?.idle()
    await engine.idle()
    expect((await store.get('core.onArrival'))?.lastFiredAt).not.toBeNull()
    expect((await store.get('core.atPlace'))?.lastFiredAt).toBeNull()
  })
})
