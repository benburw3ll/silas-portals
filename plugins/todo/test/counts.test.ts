// The console card's four numbers (Board.counts), on a fake clock and synthetic tasks: the
// Backlog, what was done from it since the week's Monday, today's done of planned, and the days
// the oldest Backlog task has waited. An empty home answers zeros and null.
import type { ActionContract, PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { add, board, done, plan, remove } from '../contract.ts'
import { weekStart } from '../server/counts.ts'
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
  fakeContext({ now: new Date(MONDAY + n * DAY_MS + min * 60_000), db }).ctx

async function run<I extends z.ZodType, O extends z.ZodType>(
  contract: ActionContract<I, O>,
  input: z.input<I>,
  ctx: ReturnType<typeof on>,
): Promise<z.output<O>> {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error(`no ${contract.name}`)
  return contract.output.parse(await found.run(contract.input.parse(input), ctx))
}

beforeEach(() => {
  db = testDb(plugin.migrations)
})

describe("the console card's counts", () => {
  it('counts the Backlog, its done this week, today and the oldest wait', async () => {
    // Last Thursday: the oldest open Backlog task.
    await run(add, { title: 'Example oldest', day: null }, on(-4))
    // Last Sunday: done from the Backlog, the week before this one.
    const sunday = await run(add, { title: 'Example last week', day: null }, on(-1))
    await run(done, { id: sunday.id }, on(-1, 1))
    // Monday: done from the Backlog this week.
    const monday = await run(add, { title: 'Example Monday', day: null }, on(0))
    await run(done, { id: monday.id }, on(0, 1))
    // Monday: a Backlog task moved onto today before it was done is today's, not the Backlog's.
    const moved = await run(add, { title: 'Example moved', day: null }, on(0, 2))
    // Tuesday: one left unchecked (carried on Wednesday), one done on its day.
    await run(add, { title: 'Example carried' }, on(1))
    const tuesday = await run(add, { title: 'Example Tuesday' }, on(1, 1))
    await run(done, { id: tuesday.id }, on(1, 2))

    // Wednesday, today.
    const today = on(2)
    const fromBacklog = await run(add, { title: 'Example from Backlog', day: null }, today)
    await run(done, { id: fromBacklog.id }, today)
    await run(plan, { id: moved.id, day: '2026-03-04' }, today)
    await run(done, { id: moved.id }, today)
    await run(add, { title: 'Example open today' }, today)
    const doneToday = await run(add, { title: 'Example done today' }, today)
    await run(done, { id: doneToday.id }, today)
    await run(add, { title: 'Example newer Backlog', day: null }, today)
    await run(add, { title: 'Example Friday', day: '2026-03-06' }, today)
    const dropped = await run(add, { title: 'Example dropped', day: null }, today)
    await run(remove, { id: dropped.id }, today)

    const b = await run(board, {}, on(2, 5))
    expect(b.counts).toEqual({
      backlog: 2,
      backlogDoneWeek: 2,
      todayDone: 3,
      todayPlanned: 5,
      oldestBacklogDays: 6,
    })
    expect(b.counts.todayDone).toBe(b.today.done)
  })

  it('answers zeros and null on an empty home', async () => {
    const b = await run(board, {}, on(2))
    expect(b.counts).toEqual({
      backlog: 0,
      backlogDoneWeek: 0,
      todayDone: 0,
      todayPlanned: 0,
      oldestBacklogDays: null,
    })
  })

  it('starts the week on Monday, as the week view does', () => {
    expect(weekStart('2026-03-02')).toBe('2026-03-02')
    expect(weekStart('2026-03-04')).toBe('2026-03-02')
    expect(weekStart('2026-03-08')).toBe('2026-03-02')
  })
})
