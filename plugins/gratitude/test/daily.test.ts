// The gratitude portal master's daily line (ADR-0025), on synthetic rows only.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { gratitudePlugin } from '../server/index.ts'
import { entries } from '../server/schema.ts'

const DAY = '2026-03-05'

function setup() {
  const plugin = gratitudePlugin()
  const db = testDb(plugin.migrations)
  const { ctx } = fakeContext({
    db,
    now: new Date('2026-03-05T14:00:00.000Z'),
    owner: { timeZone: 'UTC' },
  })
  const line = () => plugin.knows?.dailyLine(DAY, ctx)
  return { plugin, ctx, line }
}

describe('the gratitude master', () => {
  it('counts the day’s entries', async () => {
    const { plugin, ctx, line } = setup()
    expect(await line()).toBe('No gratitude entries yet.')
    // A past day is over: no "yet" (#108).
    expect(await plugin.knows?.dailyLine('2026-03-04', ctx)).toBe('No gratitude entries.')
    for (const slot of [1, 2]) {
      await ctx.db
        .insert(entries)
        .values({ day: DAY, slot, text: 'Something', correction: false, savedAtText: 'x' })
    }
    expect(await line()).toBe('2 gratitude entries.')
  })
})
