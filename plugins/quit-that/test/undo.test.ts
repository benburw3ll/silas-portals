// Silas takes back an entry logged by mistake (#1166): quit-that.undo is one of its tools, and the
// entry's id comes from quit-that.habits, since a chat keeps no tool results between messages.
// Run as core runs actions, with synthetic habits.
import type { ActionContract, PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { addHabit, habits, log, undo } from '../contract.ts'
import { quitThatPlugin } from '../server/index.ts'

const T0 = new Date('2026-03-03T15:00:00.000Z')
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000)

function setup() {
  const instance = quitThatPlugin()
  const db = testDb(instance.migrations)
  const at = (now: Date) => fakeContext({ now, db, owner: { timeZone: 'UTC' } }).ctx
  /** Runs an action as core does: input parsed (defaults applied), output checked. */
  const call = async <C extends ActionContract>(
    contract: C,
    input: z.input<C['input']>,
    ctx: PluginContext = at(T0),
  ): Promise<z.output<C['output']>> => {
    const found = instance.actions.find((a) => a.contract.name === contract.name)
    if (found === undefined) throw new Error(contract.name)
    const out = await found.run(contract.input.parse(input), ctx)
    return contract.output.parse(out) as z.output<C['output']>
  }
  const habit = async (ctx: PluginContext) => (await call(habits, {}, ctx)).habits[0]
  return { instance, at, call, habit }
}

describe('Silas undoes a Quit That entry (#1166)', () => {
  it('offers quit-that.undo to Silas, still marked as deleting', () => {
    const tools = quitThatPlugin().actions.filter((a) => a.contract.tool)
    const found = tools.find((a) => a.contract.name === 'quit-that.undo')
    expect(found?.contract).toMatchObject({ risk: 'delete', mutates: true, tool: true })
  })

  it('takes back an entry logged just now, by the id quit-that.habits lists', async () => {
    const { at, call, habit } = setup()
    await call(addHabit, { name: 'Zorbles' })
    await call(log, { habit: 'Zorbles' })
    const slip = await call(log, { habit: 'zorble' }, at(minutes(1)))
    // A later message: the id is in the habit's list, newest first.
    const before = await habit(at(minutes(2)))
    expect(before?.count).toBe(2)
    expect(before?.undoable.map((e) => e.entryId)).toEqual([slip.entryId, slip.entryId - 1])
    expect(await call(undo, { entryId: slip.entryId }, at(minutes(2)))).toEqual({
      undone: true,
      message: 'Undone.',
    })
    const after = await habit(at(minutes(2)))
    expect(after?.count).toBe(1)
    expect(after?.undoable).toHaveLength(1)
  })

  it('refuses an entry logged 31 minutes ago with its message, and lists none', async () => {
    const { at, call, habit } = setup()
    await call(addHabit, { name: 'Zorbles' })
    const old = await call(log, { habit: 'Zorbles' })
    const late = at(minutes(31))
    expect((await habit(late))?.undoable).toEqual([])
    expect(await call(undo, { entryId: old.entryId }, late)).toEqual({
      undone: false,
      message: "Too late to undo: that's only possible for 30 minutes.",
    })
    expect((await habit(late))?.count).toBe(1)
  })
})
