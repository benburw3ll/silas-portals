// Light themes (#938), with the fake bridge. Synthetic rooms, lights and themes only.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { themes as themesContract } from '../contract.ts'
import { BUILT_IN_THEMES } from '../presets.ts'
import { huePlugin } from '../server/index.ts'
import { xyFor } from '../server/paint.ts'
import { fakeBridge, secrets } from './fake-bridge.ts'

const T0 = new Date('2026-03-01T12:00:00.000Z')

function setup() {
  const bridge = fakeBridge()
  const plugin = huePlugin({ fetch: bridge.fetch, sleep: () => Promise.resolve() })
  const db = testDb(plugin.migrations)
  const run = async (name: string, input: object) => {
    const a = plugin.actions.find((x) => x.contract.name === name)
    if (a === undefined) throw new Error(`no action ${name}`)
    const f = fakeContext({ now: T0, secrets: secrets(), db })
    return await a.run(a.contract.input.parse(input), f.ctx)
  }
  return { bridge, run }
}

/** A colour as the fake bridge's lights take it: they report no gamut, so Gamut C. */
const xy = (hex: string) => xyFor(hex, { name: 'any', state: { on: true } })

describe('hue.applyTheme (#938)', () => {
  it('gives the colour lights the colours in turn and a white-only light the white', async () => {
    const s = setup()
    // Room "0" is every light: 1 and 5 show colours, 2 and 3 only whites, 4 is unreachable.
    await s.run('hue.applyTheme', { room: '0', theme: 'neon-night' })
    const puts = s.bridge.calls.filter((c) => c.method === 'PUT')
    const bri = 178 // 70 %
    expect(puts).toEqual([
      {
        method: 'PUT',
        path: '/lights/1/state',
        body: { on: true, bri, xy: xy('#ff2bd6'), transitiontime: 4 },
      },
      {
        method: 'PUT',
        path: '/lights/2/state',
        body: { on: true, bri, ct: 250, transitiontime: 4 },
      },
      {
        method: 'PUT',
        path: '/lights/3/state',
        body: { on: true, bri, ct: 250, transitiontime: 4 },
      },
      {
        method: 'PUT',
        path: '/lights/5/state',
        body: { on: true, bri, xy: xy('#7b2cff'), transitiontime: 4 },
      },
    ])
    expect(s.bridge.light('2').state).toMatchObject({ on: true, ct: 250, colormode: 'ct' })
  })

  it("saves, changes and deletes the owner's own themes, and keeps the built-in ones", async () => {
    const s = setup()
    const made = await s.run('hue.saveTheme', {
      name: 'Lagoon',
      colors: ['#00ffd0', '#0047ff'],
      kelvin: 5000,
      brightness: 50,
    })
    expect(made).toEqual({
      theme: {
        id: 'own-1',
        name: 'Lagoon',
        builtIn: false,
        colors: ['#00ffd0', '#0047ff'],
        kelvin: 5000,
        brightness: 50,
      },
    })
    const changed = { name: 'Lagoon dusk', colors: [], kelvin: 3000, brightness: 40 }
    await s.run('hue.saveTheme', { id: 'own-1', ...changed })
    const list = themesContract.output.parse(await s.run('hue.themes', {})).themes
    expect(list.map((t) => t.id)).toEqual([...BUILT_IN_THEMES.map((t) => t.id), 'own-1'])
    expect(list.at(-1)).toEqual({ id: 'own-1', builtIn: false, ...changed })

    await expect(s.run('hue.saveTheme', { id: 'own-9', ...changed })).rejects.toMatchObject({
      code: 'unknown_theme',
    })
    await expect(s.run('hue.saveTheme', { id: 'sunset', ...changed })).rejects.toMatchObject({
      code: 'built_in',
    })
    await expect(s.run('hue.deleteTheme', { id: 'neon-night' })).rejects.toMatchObject({
      code: 'built_in',
    })
    expect(await s.run('hue.deleteTheme', { id: 'own-1' })).toEqual({ deleted: true })
    expect(themesContract.output.parse(await s.run('hue.themes', {})).themes).toEqual(
      BUILT_IN_THEMES,
    )
  })
})
