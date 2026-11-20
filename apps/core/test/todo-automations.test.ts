// To-do's default automations (#943): the lights as cues for a work block and a break, end to
// end. To-do's own events and automations in a synthetic portal (its server is built elsewhere),
// Hue on the fake bridge, the fake AI client and a fake clock. Synthetic rooms and ids only.
import { defineManifest, definePlugin, SDK_API_VERSION } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { fakeBridge, KEY } from '../../../plugins/hue/test/fake-bridge.ts'
import { huePlugin } from '../../../plugins/hue/server/index.ts'
import { timerStarted } from '../../../plugins/todo/contract.ts'
import { automations } from '../../../plugins/todo/server/automations.ts'
import type { AutomationView } from '../src/automations/engine.ts'
import { testApp } from './helpers.ts'

const ROOM = '1'
const clock = new Date('2026-03-20T10:00:00.000Z')
const now = () => clock

/** To-do as core sees it for these: its timer event, its automations and their `uses`. */
const todo = definePlugin({
  manifest: defineManifest({
    id: 'todo',
    name: 'To-do',
    version: '0.0.0',
    description: 'A synthetic stand-in for the To-do portal.',
    apiVersion: SDK_API_VERSION,
    uses: ['hue.apply', 'hue.rooms'],
  }),
  events: [timerStarted],
  automations,
})

async function setup() {
  const bridge = fakeBridge()
  const t = await testApp({
    plugins: [todo, huePlugin({ fetch: bridge.fetch, sleep: () => Promise.resolve() })],
    now,
    automations: true,
  })
  await t.secrets.set('hue.bridge', JSON.stringify({ bridge: '192.0.2.10', username: KEY }))
  const may = await t.call('PATCH', '/v1/masters/hue', {
    token: t.admin,
    body: { may: { 'hue.apply': 'auto' } },
  })
  expect(may.status).toBe(200)
  const list = async () => {
    const res = await t.call('GET', '/v1/automations', { token: t.admin })
    const { automations: all } = (await res.json()) as { automations: AutomationView[] }
    return all.filter((a) => a.id.startsWith('todo.'))
  }
  const turnOn = (id: string, params: Record<string, unknown>) =>
    t.call('PATCH', `/v1/automations/${id}`, { token: t.admin, body: { on: true, params } })
  const start = async (kind: 'work' | 'break') => {
    t.bus.publish(
      timerStarted.topic,
      { sessionId: `s-${kind}`, kind, minutes: 25, endsAt: '2026-03-20T10:25:00.000Z' },
      { retain: false },
    )
    await t.automations?.idle()
    await t.delivery?.idle()
  }
  const puts = () => bridge.calls.filter((c) => c.method === 'PUT')
  return { t, list, turnOn, start, puts }
}

describe("To-do's light cues (#943)", () => {
  it('ship off, needing a room, and pass core’s checks against Hue’s actions once one is picked', async () => {
    const s = await setup()
    const listed = await s.list()
    expect(listed.map((a) => a.id)).toEqual(['todo.focusLights', 'todo.breakLights'])
    for (const a of listed) {
      expect(a).toMatchObject({ on: false, available: false, reason: '"Room" needs a value.' })
    }
    for (const a of listed) expect((await s.turnOn(a.id, { room: ROOM })).status).toBe(200)
    expect((await s.list()).map((a) => a.on)).toEqual([true, true])
    expect(s.puts()).toEqual([])
  })

  it('sets the room to the focus white when a work block starts and the break white when a break does, with no AI call', async () => {
    const s = await setup()
    expect((await s.turnOn('todo.focusLights', { room: ROOM, brightness: 150 })).status).toBe(200)
    await s.start('break')
    expect(s.puts()).toEqual([])

    await s.start('work')
    expect(s.puts()).toEqual([
      { method: 'PUT', path: `/groups/${ROOM}/action`, body: { on: true, bri: 150, ct: 300 } },
    ])

    expect((await s.turnOn('todo.breakLights', { room: ROOM })).status).toBe(200)
    await s.start('break')
    expect(s.puts()).toHaveLength(2)
    expect(s.puts()[1]).toMatchObject({ body: { on: true, bri: 90, ct: 450 } })
    expect(s.t.fakeAi.requests).toEqual([])
  })
})
