// The lights portal's motion sensors and buttons (#511), on the fake bridge with made-up sensors:
// the poll sends hue.motion and hue.buttonPressed for what is new since the last poll, never on
// its first poll, and a failed /sensors read leaves the lights' part alone.
import type { ActionImpl } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { sensors as sensorsContract } from '../contract.ts'
import { huePlugin } from '../server/index.ts'
import { fakeBridge, secrets, type FakeSensor } from './fake-bridge.ts'

const T0 = new Date('2026-03-01T12:00:00.000Z')

function setup() {
  const bridge = fakeBridge()
  const plugin = huePlugin({ fetch: bridge.fetch, sleep: () => Promise.resolve() })
  const db = testDb(plugin.migrations)
  /** The poll's clock: T0 plus this many seconds. */
  const clock = { seconds: 0 }
  const make = () =>
    fakeContext({ now: new Date(T0.getTime() + clock.seconds * 1000), secrets: secrets(), db })
  const job = plugin.jobs.find((j) => j.name === 'hue.poll')
  /** One poll; answers every event it sent. */
  const run = async () => {
    const f = make()
    await job?.run(f.job)
    return f.emitted
  }
  /** One poll; answers the sensor events it sent. */
  const poll = async () =>
    (await run()).filter((e) => e.topic === 'hue.motion' || e.topic === 'hue.buttonPressed')
  const sensor = (id: string): FakeSensor => {
    const s = bridge.state.sensors?.[id]
    if (s === undefined) throw new Error(`no sensor ${id}`)
    return s
  }
  /** The sensor reports something new at `hhmmss` (the bridge's UTC time). */
  const report = (id: string, hhmmss: string, state: Partial<FakeSensor['state']>) => {
    const s = sensor(id)
    s.state = { ...s.state, ...state, lastupdated: `2026-03-01T${hhmmss}` }
  }
  const action = (name: string): ActionImpl => {
    const a = plugin.actions.find((x) => x.contract.name === name)
    if (a === undefined) throw new Error(`no action ${name}`)
    return a
  }
  return { bridge, clock, run, poll, report, make, action }
}

describe('the poll reads the sensors (#511)', () => {
  it('sends one hue.buttonPressed per press with its button, for a ZLLSwitch and a ZGPSwitch', async () => {
    const { poll, report } = setup()
    // The first poll after start only records what the sensors last did.
    expect(await poll()).toEqual([])
    // A short press, seen as its release (2002): button 2.
    report('11', '12:00:03', { buttonevent: 2002 })
    expect(await poll()).toEqual([
      {
        topic: 'hue.buttonPressed',
        payload: { sensorId: '11', button: 2, at: '2026-03-01T12:00:03.000Z' },
      },
    ])
    // A hold of button 1, seen over three polls (repeat, repeat, long release): one press.
    report('11', '12:00:12', { buttonevent: 1001 })
    const held = await poll()
    report('11', '12:00:21', { buttonevent: 1001 })
    held.push(...(await poll()))
    report('11', '12:00:25', { buttonevent: 1003 })
    held.push(...(await poll()))
    expect(held.map((e) => e.payload)).toEqual([
      { sensorId: '11', button: 1, at: '2026-03-01T12:00:12.000Z' },
    ])
    // The same button pressed again is a new press.
    report('11', '12:00:40', { buttonevent: 1002 })
    expect((await poll()).map((e) => e.payload)).toEqual([
      { sensorId: '11', button: 1, at: '2026-03-01T12:00:40.000Z' },
    ])
    // The tap: one code per press (17 is its button 3), and its first time ("none") is no press.
    report('12', '12:00:50', { buttonevent: 17 })
    expect((await poll()).map((e) => e.payload)).toEqual([
      { sensorId: '12', button: 3, at: '2026-03-01T12:00:50.000Z' },
    ])
    expect(await poll()).toEqual([])
  })

  it('sends one hue.motion for newer motion, none for a newer "no presence"', async () => {
    const { poll, report } = setup()
    expect(await poll()).toEqual([])
    report('10', '12:00:05', { presence: true })
    expect(await poll()).toEqual([
      { topic: 'hue.motion', payload: { sensorId: '10', at: '2026-03-01T12:00:05.000Z' } },
    ])
    expect(await poll()).toEqual([])
    report('10', '12:00:35', { presence: false })
    expect(await poll()).toEqual([])
  })

  it('sends no sensor event on the first poll, whatever the sensors last did', async () => {
    const { poll, report } = setup()
    report('10', '11:59:58', { presence: true })
    report('11', '11:59:59', { buttonevent: 4000 })
    report('12', '11:59:57', { buttonevent: 34 })
    expect(await poll()).toEqual([])
  })

  it('updates the lights when the /sensors read fails, and sends no old news after a gap', async () => {
    const { bridge, clock, run, poll, report } = setup()
    expect(await poll()).toEqual([])
    bridge.sensorsDown = true
    clock.seconds = 10
    await run()
    // A light switched on elsewhere: the next poll still sends it, with no error.
    bridge.light('2').state.on = true
    clock.seconds = 20
    const updates = (await run()).filter((e) => e.topic === 'hue.updated')
    expect(updates.map((e) => e.payload)).toMatchObject([{ error: null, lightsOn: 3 }])
    // Back after more than a minute: a press from during the gap is only kept.
    bridge.sensorsDown = false
    report('11', '12:01:03', { buttonevent: 3002 })
    clock.seconds = 70
    expect(await poll()).toEqual([])
    // The next press is news again.
    report('11', '12:01:15', { buttonevent: 4002 })
    clock.seconds = 80
    expect((await poll()).map((e) => e.payload)).toEqual([
      { sensorId: '11', button: 4, at: '2026-03-01T12:01:15.000Z' },
    ])
  })

  it('hue.sensors answers the motion sensors and buttons, filtered by kind', async () => {
    const { action, make } = setup()
    const run = async (input: object) =>
      sensorsContract.output.parse(await action('hue.sensors').run(input, make().ctx))
    expect(await run({})).toEqual({
      choices: [
        { id: '10', label: 'Example Motion 1' },
        { id: '11', label: 'Example Button 1' },
        { id: '12', label: 'Example Tap 1' },
      ],
    })
    expect((await run({ kind: 'motion' })).choices.map((c) => c.id)).toEqual(['10'])
    expect((await run({ kind: 'button' })).choices.map((c) => c.id)).toEqual(['11', '12'])
  })
})
