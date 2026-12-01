// How much is in the owner now (#1362): an estimate from the half-life the owner set, nothing
// without one. Synthetic habits and amounts, a fake clock, owner's days as UTC days.
import type { ActionContract, PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { addHabit, checkIn, habits, log, updateHabit } from '../contract.ts'
import { inYouNow } from '../server/decay.ts'
import { quitThatPlugin } from '../server/index.ts'

const NOW = new Date('2026-03-04T18:00:00.000Z')
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString()

function setup() {
  const instance = quitThatPlugin()
  const db = testDb(instance.migrations)
  const make = (now = NOW) => fakeContext({ now, db, owner: { timeZone: 'UTC' } })
  const call = async <C extends ActionContract>(
    contract: C,
    input: z.input<C['input']>,
    ctx: PluginContext = make().ctx,
  ): Promise<z.output<C['output']>> => {
    const found = instance.actions.find((a) => a.contract.name === contract.name)
    if (found === undefined) throw new Error(contract.name)
    const out = await found.run(contract.input.parse(input), ctx)
    return contract.output.parse(out) as z.output<C['output']>
  }
  const command = instance.commands[0]
  if (command === undefined) throw new Error('no command')
  const checkInText = async (id: string) => (await command.run(`c ${id}`, make().ctx)).text
  return { call, checkInText }
}

describe('the estimate from a half-life', () => {
  it('halves a use each half-life, adds two up, and drops one past five half-lives', () => {
    expect(inYouNow([{ at: ago(300), amount: 200 }], 300, NOW)).toBe(100)
    const uses = [
      { at: ago(300), amount: 200 },
      { at: ago(600), amount: 100 },
      { at: ago(1501), amount: 1000 },
    ]
    expect(inYouNow(uses, 300, NOW)).toBe(125)
  })

  it('is in the status and the check-in once set, and gone when cleared', async () => {
    const { call, checkInText } = setup()
    const a = await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    await call(log, { habit: 'Habit A', amount: 200, at: ago(300) })
    // None until the owner gives a half-life.
    expect((await call(checkIn, { habit: 'Habit A' })).inYou).toBeNull()
    expect(await checkInText(a.id)).not.toContain('in you now')

    const set = await call(updateHabit, { habit: 'Habit A', halfLifeMinutes: 300 })
    expect([set.halfLifeMinutes, set.planStart]).toEqual([300, a.planStart])
    expect((await call(habits, {})).habits[0]?.inYou).toBe(100)
    expect(await checkInText(a.id)).toContain(
      'About 100 mg in you now (an estimate from a 5 h half-life).',
    )
    const cleared = await call(updateHabit, { habit: 'Habit A', halfLifeMinutes: null })
    expect(cleared.halfLifeMinutes).toBeNull()
    expect((await call(checkIn, { habit: 'Habit A' })).inYou).toBeNull()
    for (const halfLifeMinutes of [9, 10_081]) {
      await expect(call(updateHabit, { habit: 'Habit A', halfLifeMinutes })).rejects.toThrow()
    }
  })
})
