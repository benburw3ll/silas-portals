// The whoop portal master's daily line (ADR-0025) and the console tile's rings (ADR-0048), on
// synthetic rows only.
import { GLANCE_PAYLOADS } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { Data } from '../contract.ts'
import { STRESS_NOTE } from '../server/snapshot.ts'
import { whoopPlugin } from '../server/index.ts'
import { days, snapshots } from '../server/schema.ts'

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
    // In words, never a day key (#1442): the day before today's line is yesterday.
    expect(await line()).toBe('WHOOP last synced yesterday.')
    // A day before the snapshot gets no line, never a later refresh's (#108).
    expect(await plugin.knows?.dailyLine('2026-03-03', ctx)).toBeNull()
  })

  it('gives no line while WHOOP is not connected, today or after (#1143)', async () => {
    const { ctx, line, save } = setup()
    await save({ status: 'not_connected', updated_at: '2026-03-05T08:00:00.000Z' })
    expect(await line()).toBeNull()
    await ctx.db.delete(snapshots)
    await save(
      { status: 'not_connected', updated_at: '2026-03-04T08:00:00.000Z' },
      '2026-03-04T08:00:00.000Z',
    )
    expect(await line()).toBeNull()
  })

  it('never says a failing fetch synced, unless it kept the last good scores (#1143)', async () => {
    const { ctx, line, save } = setup()
    const failing = (status: 'error' | 'reauth_needed', lastGood?: Data) => ({
      status,
      error: 'WHOOP answered 503',
      error_at: '2026-03-05T08:00:00.000Z',
      ...(lastGood === undefined ? {} : { last_good: lastGood }),
    })
    const again = async (json: unknown, savedAt?: string) => {
      await ctx.db.delete(snapshots)
      await save(json, savedAt)
      return line()
    }
    expect(await again(failing('error'))).toBe("WHOOP couldn't sync.")
    expect(await again(failing('error'), '2026-03-04T08:00:00.000Z')).toBe("WHOOP couldn't sync.")
    expect(await again(failing('reauth_needed'))).toBe('WHOOP needs signing in again.')
    // The last good scores, as the rings keep showing them.
    expect(await again(failing('error', data(90, 20, null)))).toBe('Sleep 90%, recovery 20%.')
    // The day it last synced is the last good data's, not the failing fetch's.
    const older = { ...data(null, null, null), updated_at: '2026-03-02T08:00:00.000Z' }
    expect(await again(failing('error', older))).toBe(
      "WHOOP couldn't sync; it last synced on Mon, Mar 2.",
    )
    expect(await again(failing('reauth_needed', older), '2026-03-04T08:00:00.000Z')).toBe(
      'WHOOP needs signing in again; it last synced on Mon, Mar 2.',
    )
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

  it('notes the average bedtime, and nothing without one', async () => {
    const { ctx, rings, save } = setup()
    const noteAt = async (average: string | null) => {
      await ctx.db.delete(snapshots)
      await save({ ...data(72, 81, 10.5), bedtime: { average, nights: average === null ? 0 : 7 } })
      return (await rings()).note
    }
    expect(await noteAt('23:42')).toBe('Avg bedtime 11:42 PM')
    expect(await noteAt('00:05')).toBe('Avg bedtime 12:05 AM')
    expect(await noteAt(null)).toBeUndefined()
    // Two weeks kept, half an hour apart: how it moved goes with it.
    const night = (day: number, minutes: number) => ({
      date: `2026-02-${String(day).padStart(2, '0')}`,
      bedtimeMs: minutes * 60_000,
      updatedAt: '2026-03-05T08:00:00.000Z',
    })
    await ctx.db
      .insert(days)
      .values(Array.from({ length: 14 }, (_, i) => night(i + 15, i < 7 ? 732 : 702)))
    expect(await noteAt('23:42')).toBe('Avg bedtime 11:42 PM, 30m earlier')
    await ctx.db.delete(days)
    // A snapshot stored before the average was added.
    await ctx.db.delete(snapshots)
    await save(data(72, 81, 10.5))
    expect((await rings()).note).toBeUndefined()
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
