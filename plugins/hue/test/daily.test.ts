// The hue portal master's daily line (ADR-0025), on synthetic rows only.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { huePlugin } from '../server/index.ts'
import { onSince } from '../server/schema.ts'

const DAY = '2026-03-05'

function setup() {
  const plugin = huePlugin()
  const db = testDb(plugin.migrations)
  const { ctx } = fakeContext({
    db,
    now: new Date('2026-03-05T14:00:00.000Z'),
    owner: { timeZone: 'UTC' },
  })
  const line = () => plugin.knows?.dailyLine(DAY, ctx)
  return { plugin, ctx, line }
}

describe('the hue master', () => {
  it('counts the rooms last seen on', async () => {
    const { ctx, line } = setup()
    expect(await line()).toBeNull()
    await ctx.db
      .insert(onSince)
      .values({ room: '1', name: 'Room A', since: '2026-03-05T12:00:00.000Z' })
    expect(await line()).toBe('Lights on in 1 room, as last seen.')
  })

  it('has no line for a past day: the table holds only now (#108)', async () => {
    const { plugin, ctx } = setup()
    await ctx.db
      .insert(onSince)
      .values({ room: '1', name: 'Room A', since: '2026-03-05T12:00:00.000Z' })
    expect(await plugin.knows?.dailyLine('2026-03-04', ctx)).toBeNull()
  })
})
