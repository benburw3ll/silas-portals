// What an automation may ask To-do about now (#1416), on a fake clock and synthetic tasks: the open
// tasks as choices by chore id, whether one task is due today, and today's list in numbers.
import type { ActionContract, PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { add, done, taskChoices, taskDue, todayCounts } from '../contract.ts'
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
const on = (n: number) => fakeContext({ now: new Date(MONDAY + n * DAY_MS), db }).ctx

/** Runs an action as core would: its input parsed by the contract first, so defaults apply. */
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

describe('what an automation may ask To-do', () => {
  it('offers reads only: the choices, and two checks that say what ends them', () => {
    for (const c of [taskChoices, taskDue, todayCounts]) {
      expect(c).toMatchObject({ mutates: false, tool: false, automatable: true })
    }
    expect(taskDue.check).toBe(true)
    expect(todayCounts.check).toBe(true)
    expect(taskDue.description).toContain('todo.taskDone whose choreId')
  })

  it('lists the open tasks by chore id, repeating first, then by day, a chore once across its copies', async () => {
    const monday = on(0)
    const later = await run(add, { title: 'Example later task', day: '2026-03-05' }, monday)
    const parked = await run(add, { title: 'Example backlog task', day: null }, monday)
    const weekly = await run(add, { title: 'Example weekly task', repeatOn: ['tue'] }, monday)
    const today = await run(add, { title: 'Example today task' }, monday)
    const list = [
      { id: weekly.choreId, label: 'Example weekly task' },
      { id: today.choreId, label: 'Example today task' },
      { id: later.choreId, label: 'Example later task' },
      { id: parked.choreId, label: 'Example backlog task' },
    ]
    expect(await run(taskChoices, {}, monday)).toEqual({ choices: list })

    // Done, the weekly task's next copy is the same choice, once; the carried one keeps its place.
    await run(done, { id: weekly.id }, on(1))
    expect(await run(taskChoices, {}, on(1))).toEqual({ choices: list })
  })

  it('answers whether a weekly task is due today and done today, and all false for one it does not know', async () => {
    const weekly = await run(add, { title: 'Example weekly task', repeatOn: ['tue'] }, on(0))
    const ask = { task: weekly.choreId }
    // Monday: planned for Tuesday.
    expect(await run(taskDue, ask, on(0))).toEqual({ known: true, due: false, doneToday: false })
    // Tuesday: due, until it is done; its next copy is a week on.
    expect(await run(taskDue, ask, on(1))).toEqual({ known: true, due: true, doneToday: false })
    await run(done, { id: weekly.id }, on(1))
    expect(await run(taskDue, ask, on(1))).toEqual({ known: true, due: false, doneToday: true })
    expect(await run(taskDue, { task: 'example-unknown-task' }, on(1))).toEqual({
      known: false,
      due: false,
      doneToday: false,
    })
  })

  it('stays due the day after for a task that was not ticked, until it is', async () => {
    const task = await run(add, { title: 'Example one-off task' }, on(0))
    const ask = { task: task.choreId }
    expect(await run(taskDue, ask, on(0))).toEqual({ known: true, due: true, doneToday: false })
    // Tuesday: carried from Monday, so still due.
    expect(await run(taskDue, ask, on(1))).toEqual({ known: true, due: true, doneToday: false })
    await run(done, { id: task.id }, on(1))
    expect(await run(taskDue, ask, on(1))).toEqual({ known: true, due: false, doneToday: true })
  })

  it("counts today's open, carried and done tasks", async () => {
    expect(await run(todayCounts, {}, on(0))).toEqual({ open: 0, done: 0, carried: 0 })
    await run(add, { title: 'Example carried task' }, on(0))
    await run(add, { title: 'Example later task', day: '2026-03-05' }, on(0))
    const tuesday = on(1)
    await run(add, { title: 'Example today task' }, tuesday)
    const finished = await run(add, { title: 'Example done task' }, tuesday)
    await run(done, { id: finished.id }, tuesday)
    expect(await run(todayCounts, {}, tuesday)).toEqual({ open: 2, done: 1, carried: 1 })
  })
})
