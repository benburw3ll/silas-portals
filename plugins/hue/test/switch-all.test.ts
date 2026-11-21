// The Lights card's all-lights switch (hue.switchAll): off saves the lights that are on and turns
// every light off; on puts those back as they were. Against the fake bridge's invented lights.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { dashboard } from '../contract.ts'
import { huePlugin } from '../server/index.ts'
import { fakeBridge, secrets } from './fake-bridge.ts'

function setup() {
  const bridge = fakeBridge()
  const plugin = huePlugin({ fetch: bridge.fetch, sleep: () => Promise.resolve() })
  const db = testDb(plugin.migrations)
  const ctx = () =>
    fakeContext({ now: new Date('2026-03-01T12:00:00.000Z'), secrets: secrets(), db }).ctx
  const run = async (on: boolean) => {
    const a = plugin.actions.find((x) => x.contract.name === 'hue.switchAll')
    if (a === undefined) throw new Error('no hue.switchAll')
    return dashboard.output.parse(await a.run({ on }, ctx()))
  }
  const onIds = () =>
    Object.entries(bridge.state.lights)
      .filter(([, l]) => l.state.on)
      .map(([id]) => id)
  return { bridge, run, onIds }
}

describe('hue.switchAll', () => {
  it('turns every light off, then puts the ones that were on back as they were', async () => {
    const { bridge, run, onIds } = setup()
    expect(onIds()).toEqual(['1', '3'])
    const before = { ...bridge.light('1').state }

    const off = await run(false)
    expect(onIds()).toEqual([])
    expect(off.lightsOn).toBe(0)
    expect(off.restorable).toBe(2)

    // While off, the lamp's colour is changed elsewhere: back on, it is as it was.
    Object.assign(bridge.light('1').state, { bri: 20, xy: [0.3, 0.3] })
    const back = await run(true)
    expect(onIds()).toEqual(['1', '3'])
    expect(bridge.light('1').state).toMatchObject({ on: true, bri: before.bri, xy: before.xy })
    expect(back.restorable).toBe(0)
  })

  it('turns every light on when none were saved', async () => {
    const { bridge, run, onIds } = setup()
    for (const l of Object.values(bridge.state.lights)) l.state.on = false
    const on = await run(true)
    expect(onIds()).toEqual(Object.keys(bridge.state.lights))
    expect(on.restorable).toBe(0)
  })
})
