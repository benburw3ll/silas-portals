// Days, the Backlog and carry-over (ADR-0055, #1094), on a fake clock and synthetic tasks: every
// open task is on a day or in the Backlog, an unchecked one carries over as a view, and only the
// owner's press or words move it.
import type { ActionContract, PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import {
  add,
  board,
  days,
  done,
  type Board,
  type Days,
  plan,
  remove,
  reopen,
  settle,
  skip,
  start,
  stop,
  Task,
} from '../contract.ts'
import plugin from '../server/index.ts'

vi.mock('../server/patterns.ts', () => ({
  findPatterns: vi.fn(),
  topFinding: vi.fn(() => Promise.resolve(null)),
}))

// 2026-03-02 is a Monday; the fake owner's zone is UTC.
const MONDAY = Date.parse('2026-03-02T09:00:00.000Z')
const DAY_MS = 86_400_000
let db: PluginDb
/** A context `n` days (and `min` minutes) after Monday morning, on the same database. */
const on = (n: number, min = 0) =>
  fakeContext({ now: new Date(MONDAY + n * DAY_MS + min * 60_000), db })

/** Runs an action as core would: its input parsed by the contract first, so defaults apply. */
async function run<I extends z.ZodType, O extends z.ZodType>(
  contract: ActionContract<I, O>,
  input: z.input<I>,
  ctx: ReturnType<typeof on>['ctx'],
): Promise<z.output<O>> {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error(`no ${contract.name}`)
  return contract.output.parse(await found.run(contract.input.parse(input), ctx))
}

const titles = (list: readonly Task[]) => list.map((t) => t.title)
const dayList = (d: Days, day: string) => titles(d.days.find((x) => x.day === day)?.tasks ?? [])

beforeEach(() => {
  db = testDb(plugin.migrations)
})

describe('a day for every task', () => {
  it('shows a task on the day it is planned for, on the new one when moved, and the Backlog takes it off the days', async () => {
    const { ctx } = on(0)
    const task = await run(add, { title: 'Example task', day: '2026-03-05' }, ctx)
    expect(task).toMatchObject({ day: '2026-03-05', carried: false, blockMinutes: 15 })

    const week = await run(days, { days: 7 }, ctx)
    expect(week.days.map((d) => d.day)).toEqual([
      '2026-03-02',
      '2026-03-03',
      '2026-03-04',
      '2026-03-05',
      '2026-03-06',
      '2026-03-07',
      '2026-03-08',
    ])
    expect(week.days.filter((d) => d.tasks.length > 0).map((d) => d.day)).toEqual(['2026-03-05'])
    expect(dayList(week, '2026-03-05')).toEqual(['Example task'])

    // "Do it on Saturday": moved, it shows on the new day only.
    await run(plan, { id: task.id, day: '2026-03-07' }, ctx)
    const moved = await run(days, { days: 7 }, ctx)
    expect(dayList(moved, '2026-03-05')).toEqual([])
    expect(dayList(moved, '2026-03-07')).toEqual(['Example task'])

    // Into the Backlog: on no day at all, with its timer length beside it.
    await run(plan, { id: task.id, day: null }, ctx)
    const parked = await run(days, { days: 7 }, ctx)
    expect(parked.days.every((d) => d.tasks.length === 0)).toBe(true)
    expect(parked.backlog).toMatchObject([{ title: 'Example task', day: null, blockMinutes: 15 }])

    // Out again, onto today: on today's list, gone from the Backlog.
    await run(plan, { id: task.id, day: '2026-03-02' }, ctx)
    const back = await run(days, {}, ctx)
    expect(back.days).toHaveLength(1)
    expect(dayList(back, '2026-03-02')).toEqual(['Example task'])
    expect(back.backlog).toEqual([])

    // No day given is tomorrow; a day gone by is refused.
    expect((await run(plan, { id: task.id }, ctx)).day).toBe('2026-03-03')
    await expect(run(plan, { id: task.id, day: '2026-03-01' }, ctx)).rejects.toMatchObject({
      code: 'bad_day',
    })
  })

  it("puts a new task on today unless a day or the Backlog is named, and plans a chore's next one for its day", async () => {
    const { ctx } = on(0)
    expect((await run(add, { title: 'Example task' }, ctx)).day).toBe('2026-03-02')
    expect((await run(add, { title: 'Example task 2', day: null }, ctx)).day).toBeNull()
    const chore = await run(add, { title: 'Example chore', repeatDays: 7 }, ctx)
    const { repeat } = await run(done, { id: chore.id }, ctx)
    expect(repeat).toMatchObject({ day: '2026-03-09', status: 'open' })
  })

  it('answers the old name todo.snooze: an old until is not read, so it means tomorrow', async () => {
    const { ctx } = on(0)
    const task = await run(add, { title: 'Example task' }, ctx)
    const alias = plugin.actions.find((a) => a.contract.aliases?.includes('todo.snooze'))
    expect(alias?.contract.name).toBe('todo.plan')
    const old = alias?.contract.input.parse({ id: task.id, until: '2026-03-20' })
    expect(Task.parse(await alias?.run(old, ctx)).day).toBe('2026-03-03')
  })
})

describe('carry-over', () => {
  it('carries an unchecked task to today as a view, and keep, Backlog and cancel each do what they say', async () => {
    // A minute apart: the carried list below is in the order added, and two adds at one moment
    // fall back on their ids, whose order within a millisecond is random.
    const monday = (min: number) => on(0, min).ctx
    const kept = await run(add, { title: 'Example task A' }, monday(1))
    const cancelled = await run(add, { title: 'Example task B' }, monday(2))
    await run(add, { title: 'Example task C' }, monday(3))
    const ahead = await run(add, { title: 'Example task D', day: '2026-03-04' }, monday(4))
    const finished = await run(add, { title: 'Example task E' }, monday(5))
    await run(done, { id: finished.id }, monday(6))

    // Tuesday: Monday's unchecked tasks show on today, carried, and nowhere else. Nothing was
    // written overnight and nothing is sent: no job carries, the tick raises nothing.
    const tuesday = on(1)
    expect(plugin.jobs.map((j) => j.name)).toEqual([
      'todo.tick',
      'todo.weeklyReview',
      'todo.quietRooms',
    ])
    await plugin.jobs.find((j) => j.name === 'todo.tick')?.run(tuesday.job)
    const two = await run(days, { from: '2026-03-02', days: 2 }, tuesday.ctx)
    expect(dayList(two, '2026-03-02')).toEqual(['Example task E'])
    expect(dayList(two, '2026-03-03')).toEqual([
      'Example task A',
      'Example task B',
      'Example task C',
    ])
    expect(two.days[1]?.tasks.every((t) => t.carried && t.day === '2026-03-02')).toBe(true)
    expect(tuesday.raised).toEqual([])
    expect(tuesday.emitted).toEqual([])
    const b = await run(board, {}, tuesday.ctx)
    expect(b.tasks.find((t) => t.id === ahead.id)).toMatchObject({ carried: false })

    // Keep: on today. A task named that is not carried (D, on Wednesday) is left alone.
    expect(await run(settle, { choice: 'keep', ids: [kept.id, ahead.id] }, tuesday.ctx)).toEqual({
      settled: 1,
    })
    const afterKeep = await run(board, {}, tuesday.ctx)
    expect(afterKeep.tasks.find((t) => t.id === kept.id)).toMatchObject({
      day: '2026-03-03',
      carried: false,
    })
    expect(afterKeep.tasks.find((t) => t.id === ahead.id)?.day).toBe('2026-03-04')

    // Cancel is one task at a time: todo.remove.
    expect(await run(remove, { id: cancelled.id }, tuesday.ctx)).toEqual({ removed: true })

    // Backlog all: every carried task left, and only those.
    expect(await run(settle, { choice: 'backlog' }, tuesday.ctx)).toEqual({ settled: 1 })
    const settled = await run(days, {}, tuesday.ctx)
    expect(dayList(settled, '2026-03-03')).toEqual(['Example task A'])
    expect(titles(settled.backlog)).toEqual(['Example task C'])
    expect(await run(settle, { choice: 'keep' }, tuesday.ctx)).toEqual({ settled: 0 })
  })

  it("orders the board as today's list, then the days to come, the Backlog and done today", async () => {
    await run(add, { title: 'Example carried' }, on(0).ctx)
    const doneMonday = await run(add, { title: 'Example done Monday' }, on(0).ctx)
    await run(done, { id: doneMonday.id }, on(0).ctx)

    const { ctx } = on(1)
    const putOff = await run(add, { title: 'Example today 1', area: 'Home' }, ctx)
    await run(add, { title: 'Example today 2', area: 'Admin' }, ctx)
    await run(add, { title: 'Example later', day: '2026-03-05' }, ctx)
    const fromBacklog = await run(add, { title: 'Example backlog 1', day: null }, ctx)
    await run(add, { title: 'Example backlog 2', day: null }, ctx)
    await run(skip, { id: putOff.id }, ctx)

    // Starting a Backlog task's timer does not move it; done, it shows on today as done.
    await run(start, { id: fromBacklog.id }, ctx)
    expect((await run(board, {}, ctx)).tasks.find((t) => t.id === fromBacklog.id)?.day).toBeNull()
    await run(stop, { outcome: 'done' }, on(1, 15).ctx)

    const b: Board = await run(board, {}, on(1, 15).ctx)
    expect(titles(b.tasks)).toEqual([
      'Example today 2',
      'Example today 1',
      'Example carried',
      'Example later',
      'Example backlog 2',
      'Example backlog 1',
    ])
    expect(b.tasks.at(-1)).toMatchObject({ status: 'done', day: null })
    // What next: planned for today first, then the carried one, then the one put off today.
    expect(b.next.map((id) => b.tasks.find((t) => t.id === id)?.title)).toEqual([
      'Example today 2',
      'Example carried',
      'Example today 1',
    ])

    // Unticked, a task whose day has gone by comes back on today; a Backlog one stays there.
    expect((await run(reopen, { id: doneMonday.id }, ctx)).day).toBe('2026-03-03')
    expect((await run(reopen, { id: fromBacklog.id }, ctx)).day).toBeNull()
  })
})
