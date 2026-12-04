// A chore on set weekdays (#1415), on a fake clock and synthetic tasks: it goes on the first of its
// weekdays from today, its next copy on the next one after the later of its own day and today, and
// every copy keeps one chore id, which todo.taskDone carries. repeatDays and repeatOn are one or
// the other.
import type { ActionContract, PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { add, done, repeatWords, update } from '../contract.ts'
import plugin from '../server/index.ts'

vi.mock('../server/patterns.ts', () => ({
  findPatterns: vi.fn(),
  topFinding: vi.fn(() => Promise.resolve(null)),
}))

// 2026-03-02 is a Monday; the fake owner's zone is UTC.
const MONDAY = Date.parse('2026-03-02T09:00:00.000Z')
const DAY_MS = 86_400_000
let db: PluginDb
/** A context `n` days after Monday morning, on the same database. */
const on = (n: number) => fakeContext({ now: new Date(MONDAY + n * DAY_MS), db })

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

beforeEach(() => {
  db = testDb(plugin.migrations)
})

describe('a chore on weekdays', () => {
  it('goes on its first weekday from today, comes back on the next one, and keeps one chore id', async () => {
    const monday = on(0)
    // Today counts: a Monday chore added on a Monday is on today.
    expect(
      (await run(add, { title: 'Example Monday chore', repeatOn: ['mon'] }, monday.ctx)).day,
    ).toBe('2026-03-02')
    const chore = await run(add, { title: 'Example chore', repeatOn: ['fri', 'tue'] }, monday.ctx)
    expect(chore).toMatchObject({
      day: '2026-03-03',
      repeatOn: ['tue', 'fri'],
      repeatDays: null,
      choreId: chore.id,
    })

    // Done a day early (Monday): its own Tuesday is skipped, the next copy is Friday.
    const early = await run(done, { id: chore.id }, monday.ctx)
    expect(early.repeat).toMatchObject({
      day: '2026-03-06',
      repeatOn: ['tue', 'fri'],
      choreId: chore.id,
      status: 'open',
    })
    expect(monday.emitted.find((e) => e.topic === 'todo.taskDone')?.payload).toMatchObject({
      taskId: chore.id,
      choreId: chore.id,
    })

    // Done a day late (Saturday, carried from Friday): the next is the Tuesday after today.
    const saturday = on(5)
    const late = await run(done, { id: early.repeat?.id ?? '' }, saturday.ctx)
    expect(late.repeat).toMatchObject({ day: '2026-03-10', choreId: chore.id })
    expect(saturday.emitted.find((e) => e.topic === 'todo.taskDone')?.payload).toMatchObject({
      taskId: early.repeat?.id,
      choreId: chore.id,
    })
  })

  it('keeps a weekly chore on its one weekday, ticked late or a day early', async () => {
    // Added on a Sunday for Tuesdays: it is planned for that Tuesday.
    const sunday = on(-1)
    const chore = await run(add, { title: 'Example weekly chore', repeatOn: ['tue'] }, sunday.ctx)
    expect(chore.day).toBe('2026-03-03')
    // Ticked on the Wednesday, a day late: the next copy is the next Tuesday.
    const late = await run(done, { id: chore.id }, on(2).ctx)
    expect(late.repeat).toMatchObject({ day: '2026-03-10', choreId: chore.id })
    // That one ticked on the Monday, a day early: a week after its own day, not the next day.
    const early = await run(done, { id: late.repeat?.id ?? '' }, on(7).ctx)
    expect(early.repeat).toMatchObject({ day: '2026-03-17', choreId: chore.id })
  })

  it('takes repeatDays or repeatOn, never both: a call with both is refused, and setting one clears the other', async () => {
    const { ctx } = on(0)
    await expect(
      run(add, { title: 'Example chore', repeatDays: 7, repeatOn: ['tue'] }, ctx),
    ).rejects.toMatchObject({ code: 'repeat_both' })

    const task = await run(add, { title: 'Example task', repeatDays: 7 }, ctx)
    await expect(
      run(update, { id: task.id, repeatDays: 3, repeatOn: ['wed'] }, ctx),
    ).rejects.toMatchObject({ code: 'repeat_both' })
    expect(await run(update, { id: task.id, repeatOn: ['wed', 'mon'] }, ctx)).toMatchObject({
      repeatOn: ['mon', 'wed'],
      repeatDays: null,
    })
    expect(await run(update, { id: task.id, repeatDays: 3 }, ctx)).toMatchObject({
      repeatOn: null,
      repeatDays: 3,
    })
  })

  it('says a repeat in weekdays', () => {
    expect(repeatWords({ repeatDays: null, repeatOn: ['tue'] })).toBe('every Tue')
    expect(repeatWords({ repeatDays: null, repeatOn: ['mon', 'thu'] })).toBe('every Mon, Thu')
    expect(repeatWords({ repeatDays: 3, repeatOn: null })).toBe('every 3 days')
    expect(repeatWords({ repeatDays: null, repeatOn: null })).toBeNull()
  })
})
