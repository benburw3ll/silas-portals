// The ring portal master's daily line (ADR-0025), on synthetic rows only.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { ringPlugin } from '../server/index.ts'
import { events } from '../server/schema.ts'

const DAY = '2026-03-05'

function setup() {
  const plugin = ringPlugin()
  const db = testDb(plugin.migrations)
  const { ctx } = fakeContext({
    db,
    now: new Date('2026-03-05T14:00:00.000Z'),
    owner: { timeZone: 'UTC' },
  })
  const line = () => plugin.knows?.dailyLine(DAY, ctx)
  return { plugin, ctx, line }
}

describe('the ring master', () => {
  it('counts the day’s camera events', async () => {
    const { ctx, line } = setup()
    expect(await line()).toBe('No camera events.')
    await ctx.db.insert(events).values([
      { id: 'e1', cameraId: 'c1', kind: 'motion', at: '2026-03-05T10:00:00.000Z', source: 'core' },
      { id: 'e2', cameraId: 'c1', kind: 'motion', at: '2026-03-04T10:00:00.000Z', source: 'core' },
    ])
    expect(await line()).toBe('1 camera event.')
  })
})
