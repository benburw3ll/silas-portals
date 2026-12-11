import { describe, expect, it } from 'vitest'
import { SqliteLedger, type UsageEntry } from '../src/ai/ledger.ts'
import { costUsd, worstCaseUsage } from '../src/ai/pricing.ts'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { dayKey } from '../src/time.ts'

const usage = (
  inputTokens: number,
  cacheReadTokens = 0,
  cacheWriteTokens = 0,
  outputTokens = 0,
) => ({
  inputTokens,
  cacheReadTokens,
  cacheWriteTokens,
  outputTokens,
})

const entry = (at: string, usd: number, source = 'core:example'): UsageEntry => ({
  at: new Date(at),
  source,
  model: 'claude-sonnet-5-5',
  usage: usage(700, 200, 100, 50),
  usd,
  stop: 'end_turn',
  estimated: false,
})

describe('dayKey', () => {
  it('gives the calendar day in the time zone', () => {
    const at = new Date('2026-11-02T20:30:00Z')
    expect(dayKey(at, 'UTC')).toBe('2026-11-02')
    expect(dayKey(at, 'Asia/Tokyo')).toBe('2026-11-03')
    expect(dayKey(at, 'Pacific/Honolulu')).toBe('2026-11-02')
  })
})

describe('pricing', () => {
  it('prices each kind of token at its own rate', () => {
    // Sonnet 5.5: $2 in, $0.20 cache read, $2.50 cache write, $10 out, per million.
    expect(costUsd('claude-sonnet-5-5', usage(700, 200, 100, 50))).toBeCloseTo(0.00219, 10)
    expect(costUsd('claude-opus-5-5', usage(1_000_000))).toBeCloseTo(4, 10)
    expect(costUsd('claude-opus-5-5', usage(0, 0, 0, 1_000_000))).toBeCloseTo(20, 10)
  })

  it('switches Haiku to long-context rates above 100K prompt tokens', () => {
    expect(costUsd('claude-haiku-5-5', usage(100_000))).toBeCloseTo(0.01, 10)
    expect(costUsd('claude-haiku-5-5', usage(60_000, 40_001))).toBeCloseTo(
      (60_000 * 0.5 + 40_001 * 0.05) / 1e6,
      12,
    )
  })

  it('takes the worst case as every prompt token written and every output token used', () => {
    expect(worstCaseUsage(500, 2000, false)).toEqual(usage(500, 0, 0, 2000))
    expect(worstCaseUsage(500, 2000, true)).toEqual(usage(0, 0, 500, 2000))
  })
})

describe('SqliteLedger', () => {
  it('stores the owner’s day with each call and sums by day, month and source', async () => {
    const db = openDatabase(':memory:')
    await migrate(db.sqlite, [CORE_MIGRATIONS])
    const ledger = new SqliteLedger(db)
    const now = new Date('2026-11-02T12:00:00Z')
    expect(await ledger.spend(now, 'UTC')).toEqual({
      today: 0,
      month: 0,
      total: 0,
      calls: 0,
      todayCalls: 0,
      todayBySource: {},
    })
    await ledger.record(entry('2026-10-31T12:00:00Z', 0.1), 'UTC')
    // 2 November in Tokyo, though still 1 November in UTC.
    await ledger.record(entry('2026-11-01T20:00:00Z', 0.2, 'core:weight'), 'Asia/Tokyo')
    await ledger.record(entry('2026-11-02T08:00:00Z', 0.3), 'UTC')
    const s = await ledger.spend(now, 'UTC')
    expect(s.total).toBeCloseTo(0.6, 10)
    expect(s.calls).toBe(3)
    expect(s.month).toBeCloseTo(0.5, 10)
    expect(s.today).toBeCloseTo(0.5, 10)
    expect(s.todayBySource).toEqual({
      'core:example': expect.closeTo(0.3, 10) as number,
      'core:weight': expect.closeTo(0.2, 10) as number,
    })
    db.close()
  })
})
