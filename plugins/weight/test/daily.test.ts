// The weight portal master's daily line (ADR-0025), on synthetic rows only.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { weightPlugin } from '../server/index.ts'
import { entries } from '../server/schema.ts'

const DAY = '2026-03-05'

function setup() {
  const plugin = weightPlugin()
  const db = testDb(plugin.migrations)
  const { ctx } = fakeContext({
    db,
    now: new Date('2026-03-05T14:00:00.000Z'),
    owner: { timeZone: 'UTC' },
  })
  const line = () => plugin.knows?.dailyLine(DAY, ctx)
  return { plugin, ctx, line }
}

describe('the weight master', () => {
  it('says whether the owner weighed in on the day', async () => {
    const { ctx, line } = setup()
    expect(await line()).toBeNull()
    await ctx.db.insert(entries).values({ day: '2026-03-01', lbs: 150, loggedAtText: 'x' })
    expect(await line()).toBe('No weigh-in yet; the last was on 2026-03-01.')
    await ctx.db.insert(entries).values({ day: DAY, lbs: 151, loggedAtText: 'x' })
    expect(await line()).toBe('Weighed in.')
  })
})
