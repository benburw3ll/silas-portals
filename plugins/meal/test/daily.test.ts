// The meal portal master's daily line (ADR-0025), on synthetic rows only.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { mealPlugin } from '../server/index.ts'
import { checks } from '../server/schema.ts'

const DAY = '2026-03-05'

function setup() {
  const plugin = mealPlugin()
  const db = testDb(plugin.migrations)
  const { ctx } = fakeContext({
    db,
    now: new Date('2026-03-05T14:00:00.000Z'),
    owner: { timeZone: 'UTC' },
  })
  const line = () => plugin.knows?.dailyLine(DAY, ctx)
  return { plugin, ctx, line }
}

describe('the meal master', () => {
  it('says how much of the day is checked off', async () => {
    const { ctx, line } = setup()
    expect(await line()).toBeNull()
    await ctx.db.insert(checks).values([
      { day: DAY, item: 'Item A', done: true },
      { day: DAY, item: 'Item B', done: false },
    ])
    expect(await line()).toBe('1 of 2 meal items checked off.')
  })
})
