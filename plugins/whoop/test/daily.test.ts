// The whoop portal master's daily line (ADR-0025) and the console tile's rings (ADR-0048), on
// synthetic rows only.
import { GLANCE_PAYLOADS } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { Data } from '../contract.ts'
import { STRESS_NOTE } from '../server/snapshot.ts'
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
  const rings = async () => GLANCE_PAYLOADS.rings.parse(await plugin.glance?.('rings', ctx))
  const save = (json: unknown, savedAt = '2026-03-05T08:00:00.000Z') =>
    ctx.db.insert(snapshots).values({ id: 1, json: JSON.stringify(json), source: 'core', savedAt })
  return { plugin, ctx, line, rings, save }
}

/** An invented snapshot with the three scores. */
const data = (sleep: number | null, recovery: number | null, strain: number | null): Data => ({
  status: 'ok',
  updated_at: '2026-03-05T08:00:00.000Z',
  recovery: {
    score: recovery,
    hrv_ms: null,
    resting_hr: null,
    spo2: null,
    skin_temp_c: null,
    score_state: 'SCORED',
    cycle_id: 1,
    created_at: null,
  },
  strain: {
    day_strain: strain,
    kilojoule: null,
    avg_hr: null,
    max_hr: null,
    cycle_start: null,
    cycle_end: null,
    score_state: 'SCORED',
  },
  history: [],
  stress: { available: false, score: null, note: STRESS_NOTE },
  sleep: {
    performance_pct: sleep,
    hours_slept: null,
    efficiency_pct: null,
    respiratory_rate: null,
    start: null,
    end: null,
    score_state: 'SCORED',
  },
})

describe('the whoop master', () => {
  it("says the day's scores, or when WHOOP last synced", async () => {
    const { plugin, ctx, line, save } = setup()
    expect(await line()).toBeNull()
    await save(data(88, 64, 9.14))
    expect(await line()).toBe('Sleep 88%, recovery 64%, strain 9.1.')
    await ctx.db.delete(snapshots)
    await save(data(null, null, null), '2026-03-04T08:00:00.000Z')
    expect(await line()).toBe('WHOOP last synced on 2026-03-04.')
    // A day before the snapshot gets no line, never a later refresh's (#108).
    expect(await plugin.knows?.dailyLine('2026-03-03', ctx)).toBeNull()
  })
})

describe("the console tile's rings", () => {
  it('draws sleep, recovery and strain in their zones', async () => {
    const { rings, save } = setup()
    expect((await rings()).rings).toEqual([])
    await save(data(72, 81, 10.5))
    expect((await rings()).rings).toEqual([
      { label: 'Sleep', value: '72%', fraction: 0.72, tone: 'warn' },
      { label: 'Recovery', value: '81%', fraction: 0.81, tone: 'good' },
      { label: 'Strain', value: '10.5', fraction: 0.5, tone: 'info' },
    ])
  })

  it('keeps showing the last good scores while WHOOP is failing', async () => {
    const { rings, save } = setup()
    await save({
      status: 'error',
      error: 'WHOOP answered 503',
      error_at: '2026-03-05T08:00:00.000Z',
      last_good: data(90, 20, null),
    })
    expect((await rings()).rings.map((r) => [r.value, r.tone])).toEqual([
      ['90%', 'good'],
      ['20%', 'bad'],
      ['--', 'neutral'],
    ])
  })
})
