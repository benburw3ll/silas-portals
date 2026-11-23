// #1067: an automation can act on the day going over a habit's limit, from quit-that.logged's
// payload alone. A synthetic habit and a synthetic portal that counts the calls it gets.
import {
  defineAction,
  defineManifest,
  definePlugin,
  implement,
  SDK_API_VERSION,
  type PluginDef,
} from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { quitThatPlugin } from '../../../plugins/quit-that/server/index.ts'
import { testApp, type TestApp } from './helpers.ts'

let rang = 0

const bell: PluginDef = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Example Portal',
    version: '0.0.0',
    description: 'A synthetic portal.',
    apiVersion: SDK_API_VERSION,
  }),
  actions: [
    implement(
      defineAction({
        name: 'zorbulon.ring',
        description: 'Rings a synthetic bell.',
        input: z.object({}),
        output: z.object({ ok: z.boolean() }),
      }),
      () => {
        rang++
        return { ok: true }
      },
    ),
  ],
})

/** Until no event waits and no run goes. */
const settle = async (t: TestApp) => {
  for (let i = 0; i < 20; i++) {
    await t.delivery?.idle()
    await t.automations?.idle()
  }
}

describe('an automation on quit-that.logged (#1067)', () => {
  it('fires once, on the use that takes the day over its limit', async () => {
    rang = 0
    const t = await testApp({ plugins: [quitThatPlugin(), bell], automations: true })
    const added = await t.host.call('quit-that.addHabit', {
      name: 'Habit A',
      plan: { startLimit: 2 },
    })
    expect(added.ok).toBe(true)
    const res = await t.call('POST', '/v1/automations', {
      token: t.admin,
      body: {
        slug: 'overLimitBell',
        title: 'Over the limit',
        on: true,
        spec: {
          trigger: { event: 'quit-that.logged' },
          conditions: [{ payload: 'overLimit', op: 'eq', value: true }],
          actions: [{ call: 'zorbulon.ring' }],
          cooldownSeconds: 0,
          maxRunsPerHour: 60,
        },
      },
    })
    expect(res.status).toBeLessThan(300)
    for (const kind of ['had', 'had', 'waited', 'had', 'had']) {
      expect((await t.host.call('quit-that.log', { habit: 'Habit A', kind })).ok).toBe(true)
      await settle(t)
    }
    expect(rang).toBe(1)
  })
})
