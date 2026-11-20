// Physique's own line view (#942): the trend in numbers on the console's tile and the Portals
// page, the daily line's words before there is a trend, and nothing on an empty home. Synthetic
// check-ins only; Weight is off here, so the check-ins' own weights make the trend.
import { LinePayload, sceneProblems } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { manifest } from '../manifest.ts'
import { physiquePlugin } from '../server/index.ts'
import { checkins } from '../server/schema.ts'

/** A Monday. */
const NOW = new Date('2026-02-09T12:00:00.000Z')

async function glanceWith(entries: readonly object[]) {
  const plugin = physiquePlugin()
  const db = testDb(plugin.migrations)
  if (entries.length > 0) {
    await db.insert(checkins).values(entries.map((e, ord) => ({ ord, data: JSON.stringify(e) })))
  }
  const { ctx } = fakeContext({
    now: NOW,
    db,
    owner: { timeZone: 'UTC', units: { weight: 'lb', length: 'cm', temperature: 'c' } },
  })
  return (view: string) => plugin.glance?.(view, ctx)
}

describe('the line view', () => {
  it('is declared as the portal’s line, so core asks it instead of the free one', () => {
    expect(sceneProblems(manifest.scene)).toEqual([])
    expect(manifest.scene?.glance).toEqual([{ id: 'line', label: 'Body trend', shape: 'line' }])
  })

  it('shows the trend in numbers once the weeks have one', async () => {
    const glance = await glanceWith([
      { date: '2026-01-05', weight: 200, photos: ['a.jpg'], scores: { Overall: 6 } },
      { date: '2026-02-03', weight: 196, photos: ['b.jpg'], scores: { Overall: 7 } },
    ])
    const line = LinePayload.parse(await glance('line'))
    expect(line.value).toBe('Weight −4.0 lb over 4 weeks (−1.0/week) · Overall 6 → 7 over 4 weeks')
    expect(line).toMatchObject({ state: '', tone: 'neutral' })
    expect(await glance('other')).toBeNull()
  })

  it('falls back to the daily line’s words before a trend, and to nothing on an empty home', async () => {
    const one = await glanceWith([{ date: '2026-02-09', weight: null, photos: [], scores: null }])
    expect(LinePayload.parse(await one('line')).value).toBe('Checked in.')
    expect(await (await glanceWith([]))('line')).toBeNull()
  })
})
