// To-do on the shared timeline (#105, ADR-0086): `done` counts the tasks done and the Daily items
// ticked on an owner day, a reopen lowers it, the tick job writes the quiet days' 0, and the
// backfill fills every tracked day and leaves the same rows twice over. Fake clock, synthetic
// titles only.
import type { ActionContract, PluginDb } from '@silas/sdk'
import { fakeContext, type FakeTimeline } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { add, dailySet, dailyTick, done, reopen } from '../contract.ts'
import { manifest } from '../manifest.ts'
import plugin from '../server/index.ts'
import { tasks } from '../server/schema.ts'

// The fake owner's zone is UTC.
const T0 = Date.parse('2030-05-06T09:00:00.000Z')
const DAY_MIN = 24 * 60
let db: PluginDb
let rows: FakeTimeline | undefined
/** A context `min` minutes after T0, on the same database and the same timeline rows. */
function at(min: number) {
  const f = fakeContext({
    now: new Date(T0 + min * 60_000),
    db,
    manifest,
    ...(rows === undefined ? {} : { timeline: rows }),
  })
  rows ??= f.timeline
  return f
}

async function run<I extends z.ZodType, O extends z.ZodType>(
  contract: ActionContract<I, O>,
  input: z.input<I>,
  ctx: ReturnType<typeof at>['ctx'],
): Promise<z.output<O>> {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error(`no ${contract.name}`)
  return contract.output.parse(await found.run(contract.input.parse(input), ctx))
}

const counts = () => (rows?.metrics ?? []).map((r) => [r.day, r.subject, r.value, r.unit])

beforeEach(() => {
  db = testDb(plugin.migrations)
  rows = undefined
})

describe('To-do on the timeline', () => {
  it('counts tasks done and Daily items ticked, a reopen lowers the day, and quiet days read 0', async () => {
    const one = await run(add, { title: 'Task A' }, at(0).ctx)
    const two = await run(add, { title: 'Task B' }, at(0).ctx)
    await run(dailySet, { title: 'Item A' }, at(0).ctx)
    await run(done, { id: one.id }, at(10).ctx)
    await run(done, { id: two.id }, at(20).ctx)
    await run(dailyTick, { item: 'Item A' }, at(30).ctx)
    expect(counts()).toEqual([['2030-05-06', '', 3, 'count']])

    // Put back: the day it was done on goes down; an untick does too.
    await run(reopen, { id: two.id }, at(40).ctx)
    expect(counts()).toEqual([['2030-05-06', '', 2, 'count']])
    await run(dailyTick, { item: 'Item A', done: false }, at(50).ctx)
    expect(counts()).toEqual([['2030-05-06', '', 1, 'count']])

    // Two days on, the tick job writes the quiet days.
    const tick = plugin.jobs.find((j) => j.name === 'todo.tick')
    await tick?.run(at(2 * DAY_MIN).job)
    expect(counts()).toEqual([
      ['2030-05-06', '', 1, 'count'],
      ['2030-05-07', '', 0, 'count'],
      ['2030-05-08', '', 0, 'count'],
    ])
    // Counts only: no title reaches a row.
    expect(JSON.stringify([rows?.metrics, rows?.events])).not.toMatch(/Task|Item/)
  })

  it('backfills every tracked day up to today, the same rows twice over', async () => {
    const created = '2030-05-01T10:00:00.000Z'
    const base = { areaId: null, roomId: null, minutes: null, note: '', repeatDays: null }
    const row = (id: string, status: string, doneAt: string | null) => ({
      ...base,
      id,
      title: `Task ${id}`,
      repeatOn: null,
      choreId: id,
      day: null,
      status,
      notNowOn: null,
      source: 'widget',
      createdAt: created,
      updatedAt: created,
      doneAt,
      droppedAt: null,
    })
    await db
      .insert(tasks)
      .values([
        row('a', 'done', '2030-05-02T08:00:00.000Z'),
        row('b', 'done', '2030-05-02T20:00:00.000Z'),
        row('c', 'done', '2030-05-04T09:00:00.000Z'),
        row('d', 'open', null),
      ])
    const f = at(0)
    const backfill = plugin.timeline?.backfill
    if (backfill === undefined) throw new Error('timeline.backfill')
    await backfill(f.ctx, { from: '2030-05-04' })
    expect(counts().map(([day]) => day)).toEqual(['2030-05-04', '2030-05-05', '2030-05-06'])

    await backfill(f.ctx, {})
    const once = rows?.metrics
    // From the first task's day (05-01) to today: none before it.
    expect(counts().map(([day, , value]) => [day, value])).toEqual([
      ['2030-05-01', 0],
      ['2030-05-02', 2],
      ['2030-05-03', 0],
      ['2030-05-04', 1],
      ['2030-05-05', 0],
      ['2030-05-06', 0],
    ])
    await backfill(f.ctx, {})
    expect(rows?.metrics).toEqual(once)
  })
})
