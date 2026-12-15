// Ring on the shared timeline (#1402, ADR-0086): a poll writes its new events' days (moments and
// per-camera counts, by camera id), the backfill fills every day ring_events holds and leaves the
// same rows twice over, and a day's counts outlive the prune. Synthetic events, a fake clock.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { manifest } from '../manifest.ts'
import { ringPlugin } from '../server/index.ts'
import * as t from '../server/schema.ts'
import type { RingSource, SourceCamera, SourceEvent } from '../server/source.ts'

const T0 = new Date('2030-03-10T12:00:00.000Z')
const DAY_MS = 24 * 60 * 60_000
const FRONT = '1111111'
const BACK = '2222222'
const NAME = 'Test Porch'
const CLIP = 'https://example.test/clip/synthetic'

const camera = (id: string): SourceCamera => ({
  id,
  name: NAME,
  model: null,
  battery: null,
  onBattery: false,
})
const ago = (minutes: number) => new Date(T0.getTime() - minutes * 60_000).toISOString()
const event = (
  id: string,
  cameraId: string,
  kind: string,
  at: string,
  detection: string | null = null,
): SourceEvent => ({ id, cameraId, kind, detection, at, recording: CLIP })

function setup(history: Map<string, SourceEvent[]>) {
  const source: RingSource = {
    cameras: () => Promise.resolve([camera(FRONT), camera(BACK)]),
    history: (_ctx, cam) => Promise.resolve(history.get(cam.id) ?? []),
    snapshot: () => Promise.resolve(null),
    clip: () => Promise.resolve(null),
  }
  const plugin = ringPlugin({ source })
  const db = testDb(plugin.migrations)
  const [poll] = plugin.jobs
  const backfill = plugin.timeline?.backfill
  if (poll === undefined || backfill === undefined) throw new Error('ring.poll, timeline.backfill')
  return { db, poll, backfill }
}

const counts = (day: string, subject: string, dings: number, persons: number, motions: number) => [
  { metric: 'dings', subject, day, value: dings, unit: 'count' },
  { metric: 'motions', subject, day, value: motions, unit: 'count' },
  { metric: 'persons', subject, day, value: persons, unit: 'count' },
]

describe('Ring on the timeline', () => {
  it('writes each new ring, person and motion by camera id, and the day’s counts per camera', async () => {
    const s = setup(
      new Map([
        [
          FRONT,
          [
            event('9001', FRONT, 'ding', ago(1)),
            event('9002', FRONT, 'motion', ago(3), 'human'),
            event('9003', FRONT, 'motion', ago(5), 'vehicle'),
            // A live view is no moment.
            event('9004', FRONT, 'on_demand', ago(7)),
          ],
        ],
        [BACK, [event('9005', BACK, 'motion', ago(9))]],
      ]),
    )
    const f = fakeContext({ now: T0, db: s.db, manifest })
    await s.poll.run(f.job)
    const day = '2030-03-10'
    expect(f.timeline.metrics).toEqual(
      [...counts(day, FRONT, 1, 1, 1), ...counts(day, BACK, 0, 0, 1)].sort(
        (a, b) => a.metric.localeCompare(b.metric) || a.subject.localeCompare(b.subject),
      ),
    )
    expect(f.timeline.events.map((e) => [e.kind, e.subject, e.at])).toEqual([
      ['motion', BACK, ago(9)],
      ['motion', FRONT, ago(5)],
      ['person', FRONT, ago(3)],
      ['ding', FRONT, ago(1)],
    ])
    // Ids and counts only: no camera name and no recording link reaches a row.
    const rows = JSON.stringify([f.timeline.metrics, f.timeline.events])
    expect(rows).not.toContain(NAME)
    expect(rows).not.toContain('example.test')
  })

  it('backfills every day ring_events holds, the same rows twice over', async () => {
    const s = setup(new Map())
    await s.db.insert(t.events).values([
      { ...event('8001', FRONT, 'ding', '2030-03-01T09:00:00.000Z'), source: 'core' },
      { ...event('8002', BACK, 'motion', '2030-03-01T10:00:00.000Z', 'person'), source: 'core' },
      { ...event('8003', FRONT, 'motion', '2030-03-04T22:00:00.000Z'), source: 'v0.1' },
      { ...event('8004', FRONT, 'on_demand', '2030-03-06T08:00:00.000Z'), source: 'core' },
    ])
    const f = fakeContext({ now: T0, db: s.db, manifest })
    await s.backfill(f.ctx, { from: '2030-03-02' })
    expect([...new Set(f.timeline.metrics.map((r) => r.day))]).toEqual(['2030-03-04'])

    await s.backfill(f.ctx, {})
    const once = { metrics: f.timeline.metrics, events: f.timeline.events }
    expect(once.metrics.map((r) => [r.day, r.subject, r.metric, r.value])).toEqual([
      ['2030-03-01', FRONT, 'dings', 1],
      ['2030-03-01', BACK, 'dings', 0],
      ['2030-03-01', FRONT, 'motions', 0],
      ['2030-03-01', BACK, 'motions', 0],
      ['2030-03-01', FRONT, 'persons', 0],
      ['2030-03-01', BACK, 'persons', 1],
      ['2030-03-04', FRONT, 'dings', 0],
      ['2030-03-04', FRONT, 'motions', 1],
      ['2030-03-04', FRONT, 'persons', 0],
    ])
    expect(once.events.map((e) => e.kind)).toEqual(['ding', 'person', 'motion'])
    await s.backfill(f.ctx, {})
    expect({ metrics: f.timeline.metrics, events: f.timeline.events }).toEqual(once)
  })

  it('keeps a day’s counts after the prune drops its events, through a poll and a backfill', async () => {
    const history = new Map([[FRONT, [event('7001', FRONT, 'ding', ago(1))]]])
    const s = setup(history)
    const f = fakeContext({ now: T0, db: s.db, manifest })
    await s.poll.run(f.job)
    const kept = counts('2030-03-10', FRONT, 1, 0, 0)
    expect(f.timeline.metrics).toEqual(kept)

    // 91 days on, Ring lists the ring no more, and the poll's prune drops it.
    history.set(FRONT, [])
    const later = new Date(T0.getTime() + 91 * DAY_MS)
    const g = fakeContext({ now: later, db: s.db, manifest, timeline: f.timeline })
    await s.poll.run(g.job)
    expect(await s.db.select().from(t.events)).toEqual([])
    await s.backfill(g.ctx, {})
    expect(f.timeline.metrics).toEqual(kept)
    expect(f.timeline.events.map((e) => e.kind)).toEqual(['ding'])
  })
})
