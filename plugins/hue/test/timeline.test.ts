// Hue on the shared timeline (#1402, ADR-0086): a room or zone seen on or off writes `room_on` or
// `room_off` by its id, a Turn off writes its `room_off` once, and a restart with a room on
// invents nothing; the backfill has no history to rebuild and changes nothing. Synthetic rooms.
import type { FakeContextOptions } from '@silas/sdk/testing'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { manifest } from '../manifest.ts'
import { huePlugin } from '../server/index.ts'
import { fakeBridge, secrets } from './fake-bridge.ts'

const T0 = new Date('2030-03-01T12:00:00.000Z')
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000)

function start(bridge = fakeBridge(), db?: ReturnType<typeof testDb>) {
  const plugin = huePlugin({ fetch: bridge.fetch, sleep: () => Promise.resolve() })
  const store = db ?? testDb(plugin.migrations)
  const poll = plugin.jobs.find((j) => j.name === 'hue.poll')
  const alert = plugin.alerts.find((a) => a.name === 'hue.onTooLong')
  const backfill = plugin.timeline?.backfill
  if (poll === undefined || alert === undefined || backfill === undefined) throw new Error('hue')
  const make = (o: FakeContextOptions = {}) =>
    fakeContext({ now: T0, secrets: secrets(), db: store, manifest, ...o })
  return { bridge, db: store, poll, alert, backfill, make }
}

const moments = (rows: readonly { kind: string; subject: string; at: string }[]) =>
  rows.map((e) => [e.kind, e.subject, e.at])

describe('Hue on the timeline', () => {
  it('writes each room and zone on and off by its id, and a Turn off once', async () => {
    const s = start()
    const f = s.make()
    await s.poll.run(f.job)
    s.bridge.light('1').state.on = false
    await s.poll.run(s.make({ now: at(1), timeline: f.timeline }).job)
    // The Studio's Turn off, then a poll that finds its row already gone, and the zone off.
    await s.alert.onButton(
      { key: '2', button: 'off' },
      s.make({ now: at(2), timeline: f.timeline }).ctx,
    )
    await s.poll.run(s.make({ now: at(3), timeline: f.timeline }).job)
    expect(moments(f.timeline.events)).toEqual([
      ['room_on', '1', T0.toISOString()],
      ['room_on', '2', T0.toISOString()],
      ['room_on', '3', T0.toISOString()],
      ['room_off', '1', at(1).toISOString()],
      ['room_off', '2', at(2).toISOString()],
      ['room_off', '3', at(3).toISOString()],
    ])
    expect(f.timeline.metrics).toEqual([])
    // Ids only: no room or zone name reaches a row.
    const rows = JSON.stringify(f.timeline.events)
    for (const name of ['Den', 'Studio', 'Reading corner']) expect(rows).not.toContain(name)
  })

  it('invents nothing across a restart with rooms on, and the backfill changes nothing', async () => {
    const bridge = fakeBridge()
    const first = start(bridge)
    const f = first.make()
    await first.poll.run(f.job)
    const before = f.timeline.events

    // A new core on the same data home: the rooms are still on.
    const again = start(bridge, first.db)
    await again.poll.run(again.make({ now: at(5), timeline: f.timeline }).job)
    expect(f.timeline.events).toEqual(before)

    // The Den went off while core was down: its room_off comes at the first poll that sees it.
    bridge.light('1').state.on = false
    await again.poll.run(again.make({ now: at(6), timeline: f.timeline }).job)
    expect(moments(f.timeline.events.slice(before.length))).toEqual([
      ['room_off', '1', at(6).toISOString()],
    ])

    const once = f.timeline.events
    const g = again.make({ now: at(7), timeline: f.timeline })
    await again.backfill(g.ctx, {})
    await again.backfill(g.ctx, {})
    expect(f.timeline.events).toEqual(once)
  })
})
