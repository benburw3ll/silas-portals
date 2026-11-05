import { eq } from 'drizzle-orm'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { importLegacyLedger, legacyCost } from '../src/ai/legacy-import.ts'
import { SqliteLedger, type UsageEntry } from '../src/ai/ledger.ts'
import { costUsd, worstCaseUsage } from '../src/ai/pricing.ts'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { aiUsage } from '../src/db/schema/core.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { importLedger } from '../src/ops/ai.ts'
import { CliError } from '../src/ops/database.ts'
import { resolvePaths } from '../src/paths.ts'
import { dayKey } from '../src/time.ts'
import { tempHome, testConfig } from './helpers.ts'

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

describe('legacyCost (a port of v0.1 gateway costOf)', () => {
  const line = (model: string, extra: object = {}) => ({
    time: '2026-11-02T12:00:00.000Z',
    model,
    prompt_tokens: 1000,
    cached_tokens: 200,
    cache_write_tokens: 100,
    completion_tokens: 50,
    ...extra,
  })

  it('prices Claude as core does, unlisted models at _unknown, and Grok at its own row', () => {
    expect(legacyCost(line('claude-sonnet-5-5'))).toBeCloseTo(
      costUsd('claude-sonnet-5-5', usage(700, 200, 100, 50)),
      12,
    )
    const unknown = (700 * 5 + 200 * 0.5 + 100 * 6.25 + 50 * 25) / 1e6
    expect(legacyCost(line('claude-new'))).toBeCloseTo(unknown, 12)
    expect(legacyCost(line('constructor'))).toBeCloseTo(unknown, 12)
    // Grok's row has no cache-write rate, so writes cost input; reasoning costs output.
    expect(legacyCost(line('grok-4.20-0309-non-reasoning', { reasoning_tokens: 10 }))).toBeCloseTo(
      (700 * 1.25 + 200 * 0.2 + 100 * 1.25 + 60 * 2.5) / 1e6,
      12,
    )
  })
})

const BOM = String.fromCharCode(0xfeff)

/** A line as v0.1's gateway wrote it; $10 per million output tokens, so 10,000 is $0.10. */
const legacyLine = (time: string, source: string | null, completion: number, extra = {}) =>
  JSON.stringify({
    time,
    ...(source === null ? {} : { source }),
    model: 'claude-sonnet-5-5',
    prompt_tokens: 0,
    cached_tokens: 0,
    cache_write_tokens: 0,
    completion_tokens: completion,
    reasoning_tokens: 0,
    stop: 'end_turn',
    ...extra,
  }) + '\r\n'

describe('importLegacyLedger', () => {
  it('adds v0.1’s calls at its prices on the owner’s day, skips core’s, and adds nothing twice', async () => {
    const db = openDatabase(':memory:')
    await migrate(db.sqlite, [CORE_MIGRATIONS])
    const ledger = new SqliteLedger(db)
    // Core's own call, which core also appended to v0.1's log.
    await ledger.record(entry('2026-11-02T09:00:00Z', 0.00219), 'UTC')
    const meal = legacyLine('2026-11-02T08:00:00.000Z', 'meal', 10_000)
    const logs = [
      {
        file: 'ai-usage.jsonl',
        text:
          BOM +
          legacyLine('2026-11-01T23:30:00.000Z', 'telegram', 20_000) +
          meal +
          meal +
          legacyLine('2026-11-02T09:00:00.000Z', 'core:example', 0, { usd: 0.00219 }) +
          'not json\r\n',
      },
      {
        file: 'xai-usage.jsonl',
        text: legacyLine('2026-09-30T12:00:00.000Z', null, 10_000, {
          model: 'grok-4.20-0309-non-reasoning',
        }),
      },
    ]
    const closeTo = (n: number) => expect.closeTo(n, 10) as number

    expect(importLegacyLedger(db, logs, 'Asia/Tokyo')).toEqual([
      {
        file: 'ai-usage.jsonl',
        imported: 3,
        usd: closeTo(0.4),
        already: 0,
        core: 1,
        unreadable: 1,
      },
      {
        file: 'xai-usage.jsonl',
        imported: 1,
        usd: closeTo(0.025),
        already: 0,
        core: 0,
        unreadable: 0,
      },
    ])
    const now = new Date('2026-11-02T12:00:00Z')
    const after = await ledger.spend(now, 'Asia/Tokyo')
    expect([after.calls, after.total]).toEqual([5, closeTo(0.42719)])
    // In Tokyo the 23:30 UTC call already fell on 2 November.
    expect(after.todayBySource).toEqual({
      telegram: closeTo(0.2),
      meal: closeTo(0.2),
      'core:example': 0.00219,
    })
    expect(await db.orm.select().from(aiUsage).where(eq(aiUsage.source, 'unknown'))).toMatchObject([
      { day: '2026-09-30', outputTokens: 10_000, stop: 'end_turn' },
    ])

    const again = importLegacyLedger(db, logs, 'Asia/Tokyo')
    expect(again.map((r) => [r.imported, r.already])).toEqual([
      [0, 3],
      [0, 1],
    ])
    expect((await ledger.spend(now, 'Asia/Tokyo')).calls).toBe(5)
    db.close()
  })

  it('reads every file first from the command line, so a wrong path adds nothing', async () => {
    const { home, cleanup } = await tempHome()
    try {
      const db = openDatabase(resolvePaths(home).db)
      await migrate(db.sqlite, [CORE_MIGRATIONS])
      db.close()
      const file = join(home, 'ai-usage.jsonl')
      await writeFile(file, legacyLine('2026-11-02T08:00:00.000Z', 'meal', 10_000))
      const config = testConfig(home)
      await expect(importLedger(config, [file, join(home, 'missing.jsonl')])).rejects.toThrow(
        CliError,
      )
      expect(await importLedger(config, [file])).toMatchObject([{ imported: 1, already: 0 }])
      expect(await importLedger(config, [file])).toMatchObject([{ imported: 0, already: 1 }])
    } finally {
      await cleanup()
    }
  })
})
