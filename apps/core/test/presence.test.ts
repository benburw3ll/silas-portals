// The Presence sense in core (#508, ADR-0036): its pause, delete, settings and "what is kept" are
// the owner's alone (no automation, portal or nudge reaches them, the widget does), and an
// automation can read its retained state as a condition.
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
})
