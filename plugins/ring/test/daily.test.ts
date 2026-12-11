// The ring portal master's daily line (ADR-0025), on synthetic rows only.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { ringPlugin } from '../server/index.ts'
import { events, state } from '../server/schema.ts'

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
  it('counts the day’s camera events, and says no events only for a day Ring was read', async () => {
    const { ctx, line } = setup()
    // Never read (no sign-in): no zero it never measured.
    expect(await line()).toBeNull()
    // Last read the day before, down since.
    await ctx.db
      .insert(state)
      .values({ id: 1, connection: 'down', readAt: '2026-03-04T23:00:00.000Z' })
    expect(await line()).toBeNull()
    await ctx.db.update(state).set({ connection: 'ok', readAt: '2026-03-05T13:59:00.000Z' })
    expect(await line()).toBe('No camera events.')
    // An event kept for the day counts, even when Ring went down after.
    await ctx.db.update(state).set({ connection: 'down', readAt: '2026-03-04T23:00:00.000Z' })
    await ctx.db.insert(events).values([
      { id: 'e1', cameraId: 'c1', kind: 'motion', at: '2026-03-05T10:00:00.000Z', source: 'core' },
      { id: 'e2', cameraId: 'c1', kind: 'motion', at: '2026-03-04T10:00:00.000Z', source: 'core' },
    ])
    expect(await line()).toBe('1 camera event.')
  })
})
