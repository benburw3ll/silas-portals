// Weight on the shared timeline (#105, ADR-0086): a weigh-in writes its day (the weight in kg and
// a `logged` moment), a replace rewrites it, the backfill fills every day the table holds and
// leaves the same rows when run again, and a timeline that refuses never fails the save.
// Synthetic weigh-ins only.
import type { ActionImpl, PluginLogger } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { manifest } from '../manifest.ts'
import { weightPlugin } from '../server/index.ts'
import { entries } from '../server/schema.ts'

const NOW = new Date('2030-01-10T07:00:00.000Z')
const LATER = new Date('2030-01-10T08:30:00.000Z')
const OWNER = {
  timeZone: 'UTC',
  units: { weight: 'lb' as const, length: 'cm' as const, temperature: 'c' as const },
}

function setup() {
  const instance = weightPlugin()
  const db = testDb(instance.migrations)
  const found = instance.actions.find((a) => a.contract.name === 'weight.log')
  if (found === undefined) throw new Error('weight.log')
  const log: ActionImpl = found
  const backfill = instance.timeline?.backfill
  if (backfill === undefined) throw new Error('timeline.backfill')
  return { db, log, backfill }
}

const metric = (day: string, value: number) => ({
  metric: 'weight',
  subject: '',
  day,
  value,
  unit: 'kg',
})
const logged = (day: string, at: Date) => ({
  kind: 'logged',
  subject: '',
  at: at.toISOString(),
  day,
  value: null,
  unit: null,
})

describe('weight on the timeline', () => {
  it('writes a weigh-in’s day in kg, and a replace rewrites it', async () => {
    const t = setup()
    const f = fakeContext({ now: NOW, db: t.db, manifest, owner: OWNER })
    await t.log.run({ weight: 179, date: '2030-01-08' }, f.ctx)
    await t.log.run({ weight: 180 }, f.ctx)
    expect(f.timeline.metrics).toEqual([metric('2030-01-08', 81.193), metric('2030-01-10', 81.647)])
    expect(f.timeline.events).toEqual([logged('2030-01-08', NOW), logged('2030-01-10', NOW)])

    // Today's again later, and the past day's replaced on the owner's word (#1398).
    const g = fakeContext({ now: LATER, db: t.db, manifest, owner: OWNER, timeline: f.timeline })
    await t.log.run({ weight: 178.5 }, g.ctx)
    await t.log.run({ weight: 181, date: '2030-01-08', replace: true }, g.ctx)
    expect(f.timeline.metrics).toEqual([metric('2030-01-08', 82.1), metric('2030-01-10', 80.966)])
    // By time, then in the order written.
    expect(f.timeline.events).toEqual([logged('2030-01-10', LATER), logged('2030-01-08', LATER)])
  })

  it('backfills every day the table holds, the same rows twice over', async () => {
    const t = setup()
    await t.db.insert(entries).values([
      // A v0.1 row with no time: its weight, and no moment.
      { day: '2030-01-01', lbs: 182.4, loggedAtText: '' },
      {
        day: '2030-01-02',
        lbs: 181.9,
        loggedAt: '2030-01-02T06:45:00.000Z',
        loggedAtText: '2030-01-02T06:45:00.000+00:00',
      },
      {
        day: '2030-01-05',
        lbs: 181,
        loggedAt: '2030-01-05T07:10:00.000Z',
        loggedAtText: '2030-01-05T07:10:00.000+00:00',
      },
    ])
    const f = fakeContext({ now: NOW, db: t.db, manifest, owner: OWNER })
    await t.backfill(f.ctx, { from: '2030-01-02' })
    expect(f.timeline.metrics.map((r) => r.day)).toEqual(['2030-01-02', '2030-01-05'])

    await t.backfill(f.ctx, {})
    const once = { metrics: f.timeline.metrics, events: f.timeline.events }
    expect(once.metrics).toEqual([
      metric('2030-01-01', 82.735),
      metric('2030-01-02', 82.508),
      metric('2030-01-05', 82.1),
    ])
    expect(once.events).toEqual([
      logged('2030-01-02', new Date('2030-01-02T06:45:00.000Z')),
      logged('2030-01-05', new Date('2030-01-05T07:10:00.000Z')),
    ])
    await t.backfill(f.ctx, {})
    expect({ metrics: f.timeline.metrics, events: f.timeline.events }).toEqual(once)
  })

  it('saves the weigh-in when the timeline refuses, and logs no weight', async () => {
    const t = setup()
    const lines: { obj: object; msg?: string | undefined }[] = []
    const keep = (obj: object, msg?: string) => lines.push({ obj, msg })
    const log: PluginLogger = { debug: keep, info: keep, warn: keep, error: keep }
    // No manifest: every ctx.timeline call rejects.
    const f = fakeContext({ now: NOW, db: t.db, owner: OWNER, log })
    expect(await t.log.run({ weight: 180 }, f.ctx)).toMatchObject({
      saved: { date: '2030-01-10', weight: 180 },
    })
    const warned = lines.find((l) => l.msg === 'weight timeline not written')
    expect(warned?.obj).toEqual({ day: '2030-01-10', kind: 'Error' })
  })
})
