// The Daily list on the server (#1473): add, rename, tick, untick and remove, a Daily day that
// turns at 04:00, the automation's check, items kept out of everything the tasks feed, and the
// words that bring To-do's tools; and the red light's nudge and goalMet (#1475). Fake clock,
// synthetic data only.
import type { ActionContract, PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import {
  add,
  board,
  daily,
  dailyDue,
  dailyItems,
  dailyRemove,
  dailySet,
  dailyTick,
  done,
  next,
  resume,
  todayCounts,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import plugin from '../server/index.ts'
import { dailyDayAt } from '../server/time.ts'

vi.mock('../server/patterns.ts', () => ({
  findPatterns: vi.fn(),
  topFinding: vi.fn(() => Promise.resolve(null)),
}))

// 2026-03-02 is a Monday; the fake owner's zone is UTC.
const T0 = Date.parse('2026-03-02T09:00:00.000Z')
let db: PluginDb
/** A context `min` minutes after Monday 09:00, on the same database. */
const at = (min: number) => fakeContext({ now: new Date(T0 + min * 60_000), db, manifest })
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
/** Tuesday 00:30 and 04:00, in minutes after Monday 09:00. */
const TUESDAY_0030 = 15 * 60 + 30
const TUESDAY_0400 = 19 * 60

/** Runs an action as core would: its input parsed by the contract first, so defaults apply. */
async function run<I extends z.ZodType, O extends z.ZodType>(
  contract: ActionContract<I, O>,
  input: z.input<I>,
  ctx: ReturnType<typeof at>['ctx'],
): Promise<z.output<O>> {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error(`no ${contract.name}`)
  return contract.output.parse(await found.run(contract.input.parse(input), ctx))
}

const ticksOut = (c: ReturnType<typeof at>) => c.emitted.filter((e) => e.topic === 'todo.dailyDone')

beforeEach(() => {
  db = testDb(plugin.migrations)
})

describe('the Daily list', () => {
  it('adds, renames, ticks, unticks and removes, and a tick at 00:30 counts for the day before', async () => {
    const made = await run(dailySet, { title: 'Item A' }, at(0).ctx)
    // The same title in another case and spacing adds nothing.
    expect(await run(dailySet, { title: ' item  a ' }, at(1).ctx)).toEqual({
      id: made.id,
      title: 'Item A',
      already: true,
    })
    expect(await run(dailySet, { item: made.id, title: 'Item B' }, at(2).ctx)).toEqual({
      id: made.id,
      title: 'Item B',
    })

    const tick = at(3)
    expect(await run(dailyTick, { item: 'item b' }, tick.ctx)).toEqual({
      id: made.id,
      title: 'Item B',
      day: '2026-03-02',
      done: true,
    })
    expect(ticksOut(tick)).toEqual([
      { topic: 'todo.dailyDone', payload: { itemId: made.id, day: '2026-03-02', at: iso(3) } },
    ])
    expect(tick.emitted.some((e) => e.topic === 'todo.updated')).toBe(true)
    // Ticking it again is ticking once: no second event.
    const twice = at(4)
    await run(dailyTick, { item: made.id }, twice.ctx)
    expect(ticksOut(twice)).toEqual([])
    expect(await run(daily, {}, at(5).ctx)).toEqual({
      day: '2026-03-02',
      items: [{ id: made.id, title: 'Item B', done: true, doneAt: iso(3) }],
      done: 1,
      total: 1,
    })
    await run(dailyTick, { item: made.id, done: false }, at(6).ctx)
    expect(await run(daily, {}, at(7).ctx)).toMatchObject({ done: 0, total: 1 })

    // Tuesday 00:30 is still Monday's Daily day; at 04:00 Tuesday's starts, with nothing ticked.
    const late = at(TUESDAY_0030)
    expect(await run(dailyTick, { item: made.id }, late.ctx)).toMatchObject({
      day: '2026-03-02',
      done: true,
    })
    expect(ticksOut(late)).toEqual([
      {
        topic: 'todo.dailyDone',
        payload: { itemId: made.id, day: '2026-03-02', at: iso(TUESDAY_0030) },
      },
    ])
    expect(await run(daily, {}, at(TUESDAY_0400).ctx)).toMatchObject({
      day: '2026-03-03',
      items: [{ id: made.id, done: false, doneAt: null }],
    })

    expect(await run(dailyRemove, { item: made.id }, at(TUESDAY_0400).ctx)).toEqual({
      id: made.id,
      removed: true,
    })
    expect(await run(dailyRemove, { item: made.id }, at(TUESDAY_0400).ctx)).toEqual({
      id: made.id,
      removed: false,
    })
    expect(await run(daily, {}, at(TUESDAY_0400).ctx)).toMatchObject({ items: [], total: 0 })
    await expect(run(dailyTick, { item: made.id }, at(TUESDAY_0400).ctx)).rejects.toMatchObject({
      code: 'not_found',
    })
  })

  it('turns the Daily day at 04:00 on the owner clock, on a day the clocks change too', () => {
    // 2026-03-29: Central Europe skips 02:00 to 03:00, so four hours before 04:30 is 23:30 the
    // night before: the day is read from the local time, never by taking four hours off.
    expect(dailyDayAt(new Date('2026-03-29T01:30:00.000Z'), 'Europe/Berlin')).toBe('2026-03-28')
    expect(dailyDayAt(new Date('2026-03-29T02:30:00.000Z'), 'Europe/Berlin')).toBe('2026-03-29')
  })

  it('answers known and done for an automation, and both false for an item it does not know', async () => {
    expect(dailyDue).toMatchObject({ mutates: false, tool: false, automatable: true, check: true })
    expect(dailyItems).toMatchObject({ mutates: false, tool: false })
    expect(dailyDue.description).toContain('todo.dailyDone whose itemId')
    const item = await run(dailySet, { title: 'Item A' }, at(0).ctx)
    expect(await run(dailyItems, {}, at(0).ctx)).toEqual({
      choices: [{ id: item.id, label: 'Item A' }],
      nudge: 'todo.daily',
    })
    expect(await run(dailyDue, { item: item.id }, at(1).ctx)).toEqual({ known: true, done: false })
    await run(dailyTick, { item: item.id }, at(2).ctx)
    expect(await run(dailyDue, { item: item.id }, at(3).ctx)).toEqual({ known: true, done: true })
    expect(await run(dailyDue, { item: 'example-unknown-item' }, at(3).ctx)).toEqual({
      known: false,
      done: false,
    })
  })

  it('never puts a Daily item in the tasks, what next or the day’s counts', async () => {
    const task = await run(add, { title: 'Example task' }, at(0).ctx)
    const item = await run(dailySet, { title: 'Item A' }, at(0).ctx)
    await run(dailyTick, { item: item.id }, at(1).ctx)

    const b = await run(board, {}, at(2).ctx)
    expect(b.tasks.map((t) => t.id)).toEqual([task.id])
    expect(b.next).toEqual([task.id])
    expect(b.today.done).toBe(0)
    expect(b.counts).toMatchObject({ todayDone: 0, todayPlanned: 1 })
    expect(b.daily).toEqual({
      day: '2026-03-02',
      items: [{ id: item.id, title: 'Item A', done: true }],
    })
    expect((await run(next, {}, at(2).ctx)).next.map((t) => t.id)).toEqual([task.id])
    expect(await run(todayCounts, {}, at(2).ctx)).toEqual({ open: 1, done: 0, carried: 0 })
    // The daily line counts the Daily items done, and only that, on a day with nothing else.
    expect(await plugin.knows?.dailyLine('2026-03-02', at(2).ctx)).toBe('Daily: 1 done.')
  })

  it('loads todo.dailyTick within the loaded-tool cap, and "did Item A" finds To-do', async () => {
    const everyday = plugin.actions.filter((a) => a.contract.everyday === true)
    expect(dailyTick.everyday).toBe(true)
    expect(resume.everyday).not.toBe(true)
    // Core's PORTAL_LOADED_TOOLS (ADR-0085); pnpm check holds the count to core's own number.
    expect(everyday.length).toBeLessThanOrEqual(20)
    expect(manifest.keywords).toEqual(expect.arrayContaining(['daily', 'routine']))

    const item = await run(dailySet, { title: 'Item A' }, at(0).ctx)
    expect(await plugin.terms?.(at(0).ctx)).toContain('Item A')
    // todo.done by its title says it is a Daily item, rather than "no open task".
    await expect(run(done, { title: 'Item A' }, at(1).ctx)).rejects.toMatchObject({
      code: 'daily_item',
    })
    await run(dailyRemove, { item: item.id }, at(2).ctx)
    expect(await plugin.terms?.(at(2).ctx)).not.toContain('Item A')
  })
})

describe("a Daily item's red light (#1475)", () => {
  it("declares the todo.daily nudge: the owner's goals, a 04:00 day, the item as the key", () => {
    const nudge = manifest.master?.nudges?.find((n) => n.name === 'todo.daily')
    expect(nudge).toMatchObject({
      ownerGoals: true,
      dayTurnsAt: '04:00',
      ladder: [{ kind: 'lock', afterMinutes: 0 }],
      window: 'untilDayEnd',
      resolveOn: { topic: 'todo.dailyDone', key: 'itemId' },
    })
    expect(nudge).not.toHaveProperty('startAt')
    expect(manifest.master?.learns?.outcomes).toContain('todo.daily')
    expect(manifest.uses).toEqual(
      expect.arrayContaining([
        'hue.lights',
        'nudges.setLight',
        'nudges.setTime',
        'nudges.clearLight',
        'nudges.setBack',
        'nudges.allowLock',
        'nudges.list',
        'nudges.removeGoal',
      ]),
    )
  })

  it('answers goalMet true, false and null for a ticked, an open and a removed item', async () => {
    const ticked = await run(dailySet, { title: 'Item A' }, at(0).ctx)
    const open = await run(dailySet, { title: 'Item B' }, at(0).ctx)
    const removed = await run(dailySet, { title: 'Item C' }, at(0).ctx)
    // Tuesday 00:30 still counts for Monday's Daily day.
    await run(dailyTick, { item: ticked.id }, at(TUESDAY_0030).ctx)
    await run(dailyRemove, { item: removed.id }, at(1).ctx)
    // Cast: the hook's type is the SDK's (ADR-0094).
    const knows = plugin.knows as unknown as {
      goalMet: (
        goal: { nudge: string; key: string },
        day: string,
        ctx: ReturnType<typeof at>['ctx'],
      ) => Promise<boolean | null>
    }
    const met = (key: string, day: string, nudge = 'todo.daily') =>
      knows.goalMet({ nudge, key }, day, at(TUESDAY_0400).ctx)
    expect(await met(ticked.id, '2026-03-02')).toBe(true)
    expect(await met(ticked.id, '2026-03-03')).toBe(false)
    expect(await met(open.id, '2026-03-02')).toBe(false)
    expect(await met(removed.id, '2026-03-02')).toBeNull()
    expect(await met('example-unknown-item', '2026-03-02')).toBeNull()
    expect(await met(ticked.id, '2026-03-02', 'todo.quietRoom')).toBeNull()
  })
})
