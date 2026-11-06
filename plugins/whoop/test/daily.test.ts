// The whoop portal master's daily line (ADR-0025), on synthetic rows only.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { whoopPlugin } from '../server/index.ts'
import { snapshots } from '../server/schema.ts'

const DAY = '2026-03-05'

function setup() {
  const plugin = whoopPlugin()
  const db = testDb(plugin.migrations)
  const { ctx } = fakeContext({
    db,
    now: new Date('2026-03-05T14:00:00.000Z'),
    owner: { timeZone: 'UTC' },
  })
  const line = () => plugin.knows?.dailyLine(DAY, ctx)
  return { plugin, ctx, line }
}

describe('the whoop master', () => {
  it('says when its data was last saved', async () => {
    const { plugin, ctx, line } = setup()
    expect(await line()).toBeNull()
    await ctx.db
      .insert(snapshots)
      .values({ id: 1, json: '{}', source: 'core', savedAt: '2026-03-04T08:00:00.000Z' })
    expect(await line()).toBe('WHOOP data last refreshed on 2026-03-04.')
    // A day before the snapshot gets no line, never a later refresh's (#108).
    expect(await plugin.knows?.dailyLine('2026-03-03', ctx)).toBeNull()
  })
})
