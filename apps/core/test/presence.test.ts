// The Presence sense in core (#508, ADR-0036): its pause, delete, settings and "what is kept" are
// the owner's alone (no automation, portal or nudge reaches them, the widget does), and an
// automation can read its retained state as a condition. Its places are the owner's too, and its
// location fix (#509) is core's own code's alone.
import { defineAutomation } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import examplePlugin from '../../../plugins/example/server/index.ts'
import presence from '../../../plugins/presence/server/index.ts'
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
      ['presence.places', {}],
      ['presence.savePlace', { label: 'Place A', lat: 0, lon: 0 }],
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

  it('refuses presence.fix to all but core: the admin token, another portal, an automation', async () => {
    const t = await testApp({ plugins: [examplePlugin, presence], automations: true })
    const input = { lat: 0, lon: 0, live: false, at: new Date().toISOString() }
    const http = await t.call('POST', '/v1/actions/presence.fix', { token: t.admin, body: input })
    expect(http.status).toBe(404)
    for (const caller of [
      { kind: 'plugin', id: 'example' },
      { kind: 'automation', id: 'auto-test' },
    ] as const) {
      const outcome = await t.host.call('presence.fix', input, {
        caller,
        cause: freshCause('http'),
      })
      expect(outcome, caller.kind).toMatchObject({ ok: false, error: 'unknown_action' })
    }
    const named = await t.call('POST', '/v1/automations', {
      token: t.admin,
      body: {
        slug: 'fixIt',
        title: 'Fix it',
        on: false,
        spec: {
          trigger: { event: 'presence.arrived' },
          actions: [{ call: 'presence.fix', input }],
        },
      },
    })
    expect(named.status).toBe(400)
    // Core's own code reaches it; with no place named, nothing is kept.
    const core = await t.host.call('presence.fix', input, { caller: { kind: 'core', id: 'test' } })
    expect(core).toMatchObject({ ok: true, output: { kept: false, placeId: null } })
  })
})
