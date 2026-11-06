// The quit-that portal master's daily line (ADR-0025), on synthetic rows only.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { quitThatPlugin } from '../server/index.ts'
import { entries, habits } from '../server/schema.ts'

const DAY = '2026-03-05'

function setup() {
  const plugin = quitThatPlugin()
  const db = testDb(plugin.migrations)
  const { ctx } = fakeContext({
    db,
    now: new Date('2026-03-05T14:00:00.000Z'),
    owner: { timeZone: 'UTC' },
  })
  const line = () => plugin.knows?.dailyLine(DAY, ctx)
  return { plugin, ctx, line }
}

describe('the quit-that master', () => {
  it('counts the day’s log', async () => {
    const { ctx, line } = setup()
    expect(await line()).toBe('Nothing logged yet.')
    await ctx.db.insert(habits).values({
      id: 'h1',
      name: 'Habit A',
      aliases: [],
      sort: 0,
      goal: 0,
      stepBy: 1,
      stepEveryDays: 7,
      planStart: DAY,
      benefits: [],
      freshAi: false,
      createdAt: '2026-03-01T00:00:00.000Z',
    })
    await ctx.db.insert(entries).values([
      { habitId: 'h1', kind: 'had', at: '2026-03-05T10:00:00.000Z', day: DAY, createdAt: 'x' },
      { habitId: 'h1', kind: 'waited', at: '2026-03-05T11:00:00.000Z', day: DAY, createdAt: 'x' },
    ])
    expect(await line()).toBe('Logged: 1 had, 1 waited out.')
  })
})
