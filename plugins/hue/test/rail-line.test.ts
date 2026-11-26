// Hue's line on the console's rail (#1272): its own `line` view, from the glance hook core asks.
// How many lights are on, from the poll's last read; the day's line before the first read; nothing
// with no bridge or no lights, which core shows as "No data yet". A synthetic bridge only.
import { COMPACT_STATE_TEXT, freeLine, LinePayload, sceneOf, type PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { manifest } from '../manifest.ts'
import { lightsLine } from '../server/glance.ts'
import { huePlugin } from '../server/index.ts'
import { onSince } from '../server/schema.ts'
import { fakeBridge, secrets } from './fake-bridge.ts'

const NOW = new Date('2026-03-05T14:00:00.000Z')

function setup(withBridge = true) {
  const bridge = fakeBridge()
  const plugin = huePlugin({ fetch: bridge.fetch, sleep: () => Promise.resolve() })
  const fake = fakeContext({
    now: NOW,
    db: testDb(plugin.migrations),
    owner: { timeZone: 'UTC' },
    ...(withBridge ? { secrets: secrets() } : {}),
  })
  const poll = async () => {
    await plugin.jobs.find((j) => j.name === 'hue.poll')?.run(fake.job)
  }
  /** What the rail reads, as core builds it: the hook's line parsed, or the free line. */
  const railLine = async (ctx: PluginContext = fake.ctx) => {
    const raw = await plugin.glance?.('line', ctx)
    return LinePayload.parse(raw ?? freeLine({ state: 'ready' }, null))
  }
  return { bridge, plugin, fake, poll, railLine }
}

describe("Hue's rail line", () => {
  it('is its own line view, first, with the Lights card after it', () => {
    expect(sceneOf(manifest.scene, true).glance.map((v) => [v.id, v.shape])).toEqual([
      ['line', 'line'],
      ['rooms', 'card'],
    ])
  })

  it('says how many lights are on, and that every light is off when none is', async () => {
    const s = setup()
    await s.poll()
    // The synthetic bridge: two of the five lights in its rooms on (and reachable).
    expect(await s.railLine()).toEqual({ value: '2 of 5 lights on', state: '', tone: 'neutral' })

    s.bridge.light('1').state.on = false
    s.bridge.light('3').state.on = false
    await s.poll()
    // The day's line has nothing to say now (no room on): the rail still does.
    expect(await s.plugin.knows?.dailyLine('2026-03-05', s.fake.ctx)).toBeNull()
    expect((await s.railLine()).value).toBe('All 5 lights off')
  })

  it('says "No data yet" with no bridge, and the day\'s line before the first read', async () => {
    const s = setup(false)
    await s.poll()
    expect(await s.plugin.glance?.('line', s.fake.ctx)).toBeNull()
    expect((await s.railLine()).state).toBe(COMPACT_STATE_TEXT.empty)

    const fresh = setup()
    await fresh.fake.ctx.db
      .insert(onSince)
      .values({ room: '1', name: 'Room A', since: '2026-03-05T12:00:00.000Z', type: 'Room' })
    expect((await fresh.railLine()).value).toBe('Lights on in Room A.')
  })

  it('words one light and all lights', () => {
    expect(lightsLine({ lightsOn: 0, lightsTotal: 1 })).toBe('The light is off')
    expect(lightsLine({ lightsOn: 8, lightsTotal: 8 })).toBe('All 8 lights on')
    expect(lightsLine({ lightsOn: 0, lightsTotal: 0 })).toBeNull()
  })
})
