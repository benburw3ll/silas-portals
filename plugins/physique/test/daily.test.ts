// The physique portal master's daily line (ADR-0025), on synthetic rows only.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { physiquePlugin } from '../server/index.ts'
import { checkins } from '../server/schema.ts'

const DAY = '2026-03-05'

function setup() {
  const plugin = physiquePlugin()
  const db = testDb(plugin.migrations)
  const { ctx } = fakeContext({
    db,
    now: new Date('2026-03-05T14:00:00.000Z'),
    owner: { timeZone: 'UTC' },
  })
  const line = () => plugin.knows?.dailyLine(DAY, ctx)
  return { plugin, ctx, line }
}

describe('the physique master', () => {
  it('says when the last check-in was', async () => {
    const { plugin, ctx, line } = setup()
    expect(await line()).toBeNull()
    await ctx.db.insert(checkins).values({ ord: 0, data: JSON.stringify({ date: '2026-03-01' }) })
    // In words, never a day key (#1442).
    expect(await line()).toBe('Last check-in on Sun, Mar 1.')
    await ctx.db.insert(checkins).values({ ord: 1, data: JSON.stringify({ date: DAY }) })
    expect(await line()).toBe('Checked in.')
    // A past day reads the check-in on or before it, never a later one (#108); a line kept past
    // its day never says "yesterday".
    expect(await plugin.knows?.dailyLine('2026-03-03', ctx)).toBe('Last check-in on Sun, Mar 1.')
    expect(await plugin.knows?.dailyLine('2026-03-02', ctx)).toBe('Last check-in on Sun, Mar 1.')
    expect(await plugin.knows?.dailyLine('2026-02-28', ctx)).toBeNull()
  })
})
