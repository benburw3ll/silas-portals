// Quit That on the shared timeline (#105, ADR-0086): a log and an undo rewrite the habit's day by
// its id, with the plan's limit and the logged dose in kg, and the backfill rebuilds the same rows
// from the tables. Run as core runs actions, with synthetic habits; no name reaches a row.
import type { ActionContract, PluginContext } from '@silas/sdk'
import { fakeContext, type FakeTimeline } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { addHabit, addProduct, log, undo } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { quitThatPlugin } from '../server/index.ts'

const T0 = new Date('2026-03-03T15:00:00.000Z')
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000)

function setup() {
  const instance = quitThatPlugin()
  const db = testDb(instance.migrations)
  // One timeline for every action, as core keeps one per home.
  let timeline: FakeTimeline | undefined
  const at = (now: Date) => {
    const c = fakeContext({
      now,
      db,
      manifest,
      owner: { timeZone: 'UTC' },
      ...(timeline === undefined ? {} : { timeline }),
    })
    timeline ??= c.timeline
    return c
  }
  const call = async <C extends ActionContract>(
    contract: C,
    input: z.input<C['input']>,
    ctx: PluginContext = at(T0).ctx,
  ): Promise<z.output<C['output']>> => {
    const found = instance.actions.find((a) => a.contract.name === contract.name)
    if (found === undefined) throw new Error(contract.name)
    const out = await found.run(contract.input.parse(input), ctx)
    return contract.output.parse(out) as z.output<C['output']>
  }
  return { instance, db, at, call, rows: () => at(T0).timeline }
}

const metric = (metric: string, subject: string, day: string, value: number, unit: string) => ({
  metric,
  subject,
  day,
  value,
  unit,
})
const moment = (kind: string, subject: string, at: Date) => ({
  kind,
  subject,
  at: at.toISOString(),
  day: at.toISOString().slice(0, 10),
  value: null,
  unit: null,
})

describe('the shared timeline (#105)', () => {
  it('rewrites the day on a log and an undo, by the habit’s id, with its limit and its dose in kg', async () => {
    const { at, call, rows } = setup()
    const { id } = await call(addHabit, {
      name: 'Zorbles',
      amountUnit: 'mg',
      plan: { startLimit: 3 },
    })
    await call(log, { habit: 'Zorbles', amount: 40 })
    const slip = await call(log, { habit: 'Zorbles', amount: 20 }, at(minutes(1)).ctx)
    await call(log, { habit: 'Zorbles', kind: 'waited' }, at(minutes(2)).ctx)
    const day = '2026-03-03'
    expect(rows().metrics).toEqual([
      metric('dose', id, day, 0.00006, 'kg'),
      metric('limit', id, day, 3, 'count'),
      metric('uses', id, day, 2, 'count'),
      metric('waits', id, day, 1, 'count'),
    ])
    expect(rows().events).toEqual([
      moment('had', id, T0),
      moment('had', id, minutes(1)),
      moment('waited', id, minutes(2)),
    ])

    await call(undo, { entryId: slip.entryId }, at(minutes(3)).ctx)
    expect(rows().metrics).toEqual([
      metric('dose', id, day, 0.00004, 'kg'),
      metric('limit', id, day, 3, 'count'),
      metric('uses', id, day, 1, 'count'),
      metric('waits', id, day, 1, 'count'),
    ])
    expect(rows().events).toEqual([moment('had', id, T0), moment('waited', id, minutes(2))])
    expect(JSON.stringify(rows())).not.toMatch(/Zorbles/i)
  })

  it('counts a use logged without an amount at the default product’s dose, as the portal’s day total does', async () => {
    const { at, call, rows } = setup()
    const { id } = await call(addHabit, {
      name: 'Zorbles',
      amountUnit: 'mg',
      presets: [{ name: 'Fizz', amount: 80 }],
    })
    await call(log, { habit: 'Zorbles', method: 'Fizz' })
    await call(log, { habit: 'Zorbles' }, at(minutes(1)).ctx)
    expect(rows().metrics.filter((r) => r.metric === 'dose')).toEqual([
      metric('dose', id, '2026-03-03', 0.00016, 'kg'),
    ])
  })

  it('reprices a use logged without an amount when the default product changes', async () => {
    const { at, call, rows } = setup()
    const { id } = await call(addHabit, { name: 'Zorbles', amountUnit: 'mg' })
    await call(log, { habit: 'Zorbles' })
    const dose = () => rows().metrics.filter((r) => r.metric === 'dose')
    expect(dose()).toEqual([metric('dose', id, '2026-03-03', 0.000001, 'kg')])
    await call(
      addProduct,
      { habit: 'Zorbles', name: 'Fizz', sizeUnit: 'piece', dose: 80 },
      at(minutes(1)).ctx,
    )
    expect(dose()).toEqual([metric('dose', id, '2026-03-03', 0.00008, 'kg')])
  })

  it('backfills every day from the tables as the actions wrote them, the same twice', async () => {
    const { instance, db, call, rows } = setup()
    const z1 = await call(addHabit, { name: 'Zorbles', amountUnit: 'mg', plan: { startLimit: 3 } })
    const q1 = await call(addHabit, { name: 'Quibbles', plan: { mode: 'track' } })
    // Yesterday, before the plan started: a use with an amount, so a dose and no limit.
    await call(log, { habit: 'Zorbles', amount: 30, at: '2026-03-02T20:00:00.000Z' })
    // Today: a use with no amount, which counts 1 mg as the portal's day total does for a habit
    // with no products, and an urge of a habit tracked only (no limit).
    await call(log, { habit: 'Zorbles' })
    await call(log, { habit: 'Quibbles', kind: 'waited' })
    const written = rows()

    // A timeline that has nothing yet, as on a home where the portal's backfill runs first.
    const fresh = fakeContext({ now: T0, db, manifest, owner: { timeZone: 'UTC' } })
    const hook = instance.timeline
    if (hook === null) throw new Error('no timeline hook')
    await hook.backfill(fresh.ctx, {})
    const once = { metrics: fresh.timeline.metrics, events: fresh.timeline.events }
    await hook.backfill(fresh.ctx, {})
    expect({ metrics: fresh.timeline.metrics, events: fresh.timeline.events }).toEqual(once)
    expect(once).toEqual({ metrics: written.metrics, events: written.events })

    const of = (subject: string) =>
      once.metrics.filter((r) => r.subject === subject).map((r) => [r.day, r.metric, r.value])
    expect(of(z1.id)).toEqual([
      ['2026-03-02', 'dose', 0.00003],
      ['2026-03-02', 'uses', 1],
      ['2026-03-02', 'waits', 0],
      ['2026-03-03', 'dose', 0.000001],
      ['2026-03-03', 'limit', 3],
      ['2026-03-03', 'uses', 1],
      ['2026-03-03', 'waits', 0],
    ])
    expect(of(q1.id)).toEqual([
      ['2026-03-03', 'uses', 0],
      ['2026-03-03', 'waits', 1],
    ])
    expect(JSON.stringify(once)).not.toMatch(/Zorbles|Quibbles/i)
  })

  it('reads 0 on a tracked habit’s quiet days, nothing before it began, and the 5-minute job fills them to today', async () => {
    const { instance, db, at, call, rows } = setup()
    const on = (day: number) => new Date(Date.UTC(2026, 2, day, 10))
    const { id } = await call(addHabit, { name: 'Zorbles', amountUnit: 'mg' }, at(on(1)).ctx)
    await call(log, { habit: 'Zorbles', amount: 10 }, at(on(1)).ctx)
    await call(log, { habit: 'Zorbles', amount: 20 }, at(on(4)).ctx)
    const cues = instance.jobs.find((j) => j.name === 'quit-that.cues')
    if (cues === undefined) throw new Error('quit-that.cues')
    await cues.run(at(on(6)).job)
    const uses = rows()
      .metrics.filter((r) => r.metric === 'uses')
      .map((r) => [r.day, r.value])
    expect(uses).toEqual([
      ['2026-03-01', 1],
      ['2026-03-02', 0],
      ['2026-03-03', 0],
      ['2026-03-04', 1],
      ['2026-03-05', 0],
      ['2026-03-06', 0],
    ])
    // A quiet day: no limit while the plan measures its first week, and a dose of 0 in kg.
    expect(rows().metrics.filter((r) => r.day === '2026-03-02')).toEqual([
      metric('dose', id, '2026-03-02', 0, 'kg'),
      metric('uses', id, '2026-03-02', 0, 'count'),
      metric('waits', id, '2026-03-02', 0, 'count'),
    ])

    const fresh = fakeContext({ now: on(6), db, manifest, owner: { timeZone: 'UTC' } })
    const hook = instance.timeline
    if (hook === null) throw new Error('no timeline hook')
    await hook.backfill(fresh.ctx, {})
    const once = fresh.timeline.metrics
    await hook.backfill(fresh.ctx, {})
    expect(fresh.timeline.metrics).toEqual(once)
    expect(once).toEqual(rows().metrics)
  })
})
