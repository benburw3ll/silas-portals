// Meal on the shared timeline (#105, ADR-0086): ending a day writes its counts, perfect, fail day
// and `day_ended` moment; a fail day marked or taken back rewrites the day, the day in progress's
// too; the backfill fills every ended day and fail day from the tables (a day's last record, a
// late one with no moment, the owner's local end time made UTC) and leaves the same rows when run
// again. Synthetic plan and days only (fixtures.ts).
import type { TimelineMetricRow } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { manifest } from '../manifest.ts'
import { mealPlugin } from '../server/index.ts'
import { failDays, history } from '../server/schema.ts'
import { seed } from './fixtures.ts'

// Wednesday 2026-03-04, 18:00 UTC: the meal day in progress is that Wednesday.
const NOW = new Date('2026-03-04T18:00:00.000Z')

async function setup() {
  const plugin = mealPlugin()
  const db = testDb(plugin.migrations)
  await seed(db)
  const { timeline } = fakeContext({ manifest })
  const make = (o: FakeContextOptions = {}) =>
    fakeContext({ now: NOW, db, manifest, timeline, ...o })
  const run = async (name: string, input: object = {}) => {
    const a = plugin.actions.find((x) => x.contract.name === name)
    if (a === undefined) throw new Error(`no action ${name}`)
    return await a.run(a.contract.input.parse(input), make().ctx)
  }
  const backfill = plugin.timeline?.backfill
  if (backfill === undefined) throw new Error('timeline.backfill')
  return { db, make, run, backfill, timeline }
}

/** A day's metrics as the timeline sorts them: by name. */
const day = (date: string, values: Record<string, number>): TimelineMetricRow[] =>
  Object.keys(values)
    .sort()
    .map((metric) => ({
      metric,
      subject: '',
      day: date,
      value: values[metric] ?? NaN,
      unit: 'count',
    }))
const ended = (date: string, at: string) => ({
  kind: 'day_ended',
  subject: '',
  at,
  day: date,
  value: null,
  unit: null,
})

describe('meal on the timeline', () => {
  it('writes an ended day, and rewrites it when a fail day is marked or taken back', async () => {
    const s = await setup()
    // The day in progress counted as a fail day, then taken back: fail_day 1, then nothing.
    await s.run('meal.fail_day', { failed: true })
    expect(s.timeline.metrics).toEqual(day('2026-03-04', { fail_day: 1 }))
    await s.run('meal.fail_day', { failed: false })
    expect(s.timeline.metrics).toEqual([])

    // Wednesday ends with two of its five foods and pins ticked.
    await s.run('meal.end_day')
    const counts = { items_due: 5, items_done: 2, perfect: 0 }
    expect(s.timeline.metrics).toEqual(day('2026-03-04', { ...counts, fail_day: 0 }))
    expect(s.timeline.events).toEqual([ended('2026-03-04', NOW.toISOString())])

    // Marked a fail day once it has ended, then taken back: the same day rewritten each time.
    await s.run('meal.fail_day', { failed: true, date: '2026-03-04' })
    expect(s.timeline.metrics).toEqual(day('2026-03-04', { ...counts, fail_day: 1 }))
    await s.run('meal.fail_day', { failed: false, date: '2026-03-04' })
    expect(s.timeline.metrics).toEqual(day('2026-03-04', { ...counts, fail_day: 0 }))
    expect(s.timeline.events).toEqual([ended('2026-03-04', NOW.toISOString())])
  })

  it('backfills every ended day and fail day, the same rows twice over', async () => {
    const s = await setup()
    const at = '2026-03-01T00:00:00.000Z'
    await s.db.batch([
      // A v0.1 line with its counts and no end time: no moment.
      s.db.insert(history).values({
        date: '2026-02-27',
        record: { date: '2026-02-27', perfect: false, dueCount: 6, doneCount: 4 },
      }),
      // A record a tick made on a day nobody ended: its time is the tick's, so no moment.
      s.db.insert(history).values({
        date: '2026-02-26',
        record: {
          date: '2026-02-26',
          endedAt: '2026-03-01T09:00:00',
          perfect: true,
          dueCount: 5,
          doneCount: 5,
          late: true,
        },
      }),
      // Monday ended again: its last record is the one that counts.
      s.db.insert(history).values({
        date: '2026-03-02',
        record: {
          date: '2026-03-02',
          endedAt: '2026-03-03T04:01:00',
          perfect: false,
          dueCount: 5,
          doneCount: 4,
        },
      }),
      // A fail day nobody logged.
      s.db
        .insert(failDays)
        .values({ date: '2026-02-25', byExtras: false, createdAt: at, updatedAt: at }),
    ])
    // The record's end time is the owner's local time: 04:01 in Madrid is 03:01 UTC in March.
    const f = s.make({ owner: { timeZone: 'Europe/Madrid' } })
    await s.backfill(f.ctx, { from: '2026-02-27' })
    expect([...new Set(s.timeline.metrics.map((r) => r.day))]).toEqual(['2026-02-27', '2026-03-02'])

    await s.backfill(f.ctx, {})
    const once = { metrics: s.timeline.metrics, events: s.timeline.events }
    expect(once.metrics).toEqual([
      ...day('2026-02-25', { fail_day: 1 }),
      ...day('2026-02-26', { items_due: 5, items_done: 5, perfect: 1, fail_day: 0 }),
      ...day('2026-02-27', { items_due: 6, items_done: 4, perfect: 0, fail_day: 0 }),
      ...day('2026-03-02', { items_due: 5, items_done: 4, perfect: 0, fail_day: 0 }),
    ])
    expect(once.events).toEqual([ended('2026-03-02', '2026-03-03T03:01:00.000Z')])
    await s.backfill(f.ctx, {})
    expect({ metrics: s.timeline.metrics, events: s.timeline.events }).toEqual(once)
  })
})
