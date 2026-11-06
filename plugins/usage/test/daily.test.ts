// The usage portal master's daily line (ADR-0025), on synthetic rows only.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { usagePlugin } from '../server/index.ts'

const DAY = '2026-03-05'

function setup() {
  const plugin = usagePlugin()
  const db = testDb(plugin.migrations)
  const { ctx } = fakeContext({
    db,
    now: new Date('2026-03-05T14:00:00.000Z'),
    owner: { timeZone: 'UTC' },
  })
  const line = () => plugin.knows?.dailyLine(DAY, ctx)
  return { plugin, ctx, line }
}

describe('the usage master', () => {
  it('has nothing to say for a day: its numbers are live', async () => {
    const { line } = setup()
    expect(await line()).toBeNull()
  })
})
