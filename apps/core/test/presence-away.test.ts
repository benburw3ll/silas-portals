// A rule on leaving home (#1410): an automation on presence.left that turns every light off passes
// the checks, runs once when Presence's check declares away, and not while home. Presence ships
// no automation of its own: a fresh home with it switched on has none. A fake clock, a fake probe
// and the fake Hue bridge; synthetic devices, documentation addresses and lights only.
import { MAX_MASTER_TEXT_CHARS } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { fakeBridge, KEY } from '../../../plugins/hue/test/fake-bridge.ts'
import { huePlugin } from '../../../plugins/hue/server/index.ts'
import { presencePlugin } from '../../../plugins/presence/server/index.ts'
import type { Device } from '../../../plugins/presence/server/probe.ts'
import { testApp } from './helpers.ts'

const T0 = new Date('2026-03-20T07:00:00.000Z')
let clock = T0
const now = () => clock
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000)

/** Sees the kept devices while `here` is true; never sweeps. */
class FakeProbe {
  here = true
  look(devices: readonly Device[]): Promise<string[]> {
    return Promise.resolve(this.here ? devices.map((d) => d.id) : [])
  }
}

const PHONE = [{ id: 'Phone', mac: '02-00-5e-00-53-01', ip: '192.0.2.20' }]

const AWAY_LIGHTS = {
  trigger: { event: 'presence.left' },
  actions: [{ call: 'hue.set', input: { target: 'all', power: 'off' } }],
}

describe('a rule on leaving home (#1410)', () => {
  it('turns every light off once when the check declares away, and never while home', async () => {
    clock = T0
    const bridge = fakeBridge()
    const probe = new FakeProbe()
    const t = await testApp({
      plugins: [
        presencePlugin({ probe }),
        huePlugin({ fetch: bridge.fetch, sleep: () => Promise.resolve() }),
      ],
      now,
      automations: true,
    })
    await t.secrets.set('hue.bridge', JSON.stringify({ bridge: '192.0.2.10', username: KEY }))
    await t.secrets.set('presence.devices', JSON.stringify(PHONE))
    // The owner lets automations turn the lights off (otherwise the host answers needs_ok).
    const may = await t.call('PATCH', '/v1/masters/hue', {
      token: t.admin,
      body: { may: { 'hue.set': 'auto' } },
    })
    expect(may.status).toBe(200)

    // The automation Silas would propose and the owner approves: it passes the checks.
    const saved = await t.call('POST', '/v1/automations', {
      token: t.admin,
      body: { slug: 'awayLightsOff', title: 'Lights off when away', on: true, spec: AWAY_LIGHTS },
    })
    expect(saved.status).toBe(201)
    const engine = t.automations
    if (engine === undefined) throw new Error('no automations engine')
    const view = (await engine.list()).find((v) => v.id === 'core.awayLightsOff')
    expect(view).toMatchObject({ on: true, available: true, problems: [] })

    const check = t.host.jobs().find((j) => j.name === 'presence.check')
    if (check === undefined) throw new Error('no presence.check')
    const run = async (n: number) => {
      clock = minutes(n)
      await check.run(AbortSignal.timeout(10_000), clock)
      await t.delivery?.idle()
      await engine.idle()
    }
    const offs = () =>
      bridge.calls.filter(
        (c) => c.method === 'PUT' && JSON.stringify(c.body ?? {}).includes('"on":false'),
      )

    // Home, then off the Wi-Fi for less than the away time (12 minutes): nothing runs.
    await run(0)
    probe.here = false
    for (let n = 1; n <= 11; n++) await run(n)
    expect(offs()).toEqual([])
    expect(await t.host.call('presence.status', {})).toMatchObject({ output: { home: true } })

    // The away time passes: away, and the lights go off once.
    await run(12)
    expect(await t.host.call('presence.status', {})).toMatchObject({ output: { home: false } })
    expect(offs().length).toBeGreaterThan(0)
    const after = offs().length
    expect(Object.values(bridge.state.lights).some((l) => l.state.on)).toBe(false)
    expect((await engine.list()).find((v) => v.id === 'core.awayLightsOff')?.lastFiredAt).toBe(
      minutes(12).toISOString(),
    )
    // Still away: no second run.
    for (let n = 13; n <= 15; n++) await run(n)
    expect(offs()).toHaveLength(after)
    expect(t.fakeAi.requests).toEqual([])
  })

  it('tells Silas home or away is the Wi-Fi signal and the wait is the away time, and no place or tag', () => {
    const knows = presencePlugin().manifest.master?.knows
    const lines = [...(knows?.catalog ?? []), ...(knows?.data ?? []).map((d) => d.about)]
    const text = lines.join('\n')
    expect(text).toMatch(/home Wi-Fi/)
    expect(text).toMatch(/away time/)
    expect(text).toMatch(/automation on presence\.left/)
    expect(text).not.toMatch(/place|item|tag|fix|coordinate|Find My/i)
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(MAX_MASTER_TEXT_CHARS)
  })

  it('ships no automation: a fresh home with Presence switched on has none', async () => {
    const t = await testApp({
      plugins: [presencePlugin({ probe: new FakeProbe() })],
      automations: true,
    })
    expect(await t.automations?.list()).toEqual([])
    const presence = t.host.registry.plugins.find((p) => p.manifest.id === 'presence')
    expect(presence?.automations ?? []).toEqual([])
    expect(presence?.manifest.master?.nudges ?? []).toEqual([])
  })
})
