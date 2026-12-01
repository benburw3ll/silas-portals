// The quit-that portal master's daily line (ADR-0025), on synthetic rows only.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { eq } from 'drizzle-orm'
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
    expect(await line()).toBe('Logged: Habit A 1 had, 1 waited out.')
  })

  it('says where the first habit stands on a day with nothing logged yet (#1303)', async () => {
    const { plugin, ctx, line } = setup()
    const habit = (id: string, name: string, sort: number, startLimit: number | null) => ({
      id,
      name,
      aliases: [],
      sort,
      startLimit,
      goal: 0,
      stepBy: 1,
      stepEveryDays: 7,
      planStart: '2026-03-01',
      benefits: [],
      freshAi: false,
      createdAt: '2026-03-01T00:00:00.000Z',
    })
    // Still measuring: no limit yet, so the count alone.
    await ctx.db.insert(habits).values(habit('h1', 'Habit A', 0, null))
    expect(await line()).toBe('Habit A: 0 today.')
    // On a step-down plan, the first habit in the owner's order against today's limit.
    await ctx.db.update(habits).set({ startLimit: 3 }).where(eq(habits.id, 'h1'))
    await ctx.db.insert(habits).values(habit('h2', 'Habit B', 1, 5))
    expect(await line()).toBe('Habit A: 0 today · 3 under.')
    // A past day with nothing logged is over: no standing for it.
    expect(await plugin.knows?.dailyLine('2026-03-04', ctx)).toBe('Nothing logged.')
  })
})
