import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  legacyCost,
  LegacyLedger,
  toLegacyLine,
  type LegacyConfig,
} from '../src/ai/legacy-ledger.ts'
import { mirrored, SqliteLedger, type Ledger, type UsageEntry } from '../src/ai/ledger.ts'
import { costUsd, worstCaseUsage } from '../src/ai/pricing.ts'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { dayKey } from '../src/time.ts'
import { MemoryLedger, silentLogger } from './helpers.ts'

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

const BOM = String.fromCharCode(0xfeff)

const LEGACY_CONFIG: LegacyConfig = {
  default_model: 'claude-sonnet-5-5',
  caps: { daily_usd: 1, monthly_usd: 5, total_usd: 5 },
  prices_per_million_usd: {
    'claude-sonnet-5-5': { input: 2, cached_input: 0.2, cache_write: 2.5, output: 10 },
    _unknown: { input: 5, cached_input: 0.5, cache_write: 6.25, output: 25 },
    'old-model': { input: 1, cached_input: 0.2, output: 2 },
  },
}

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

  it('matches core for the models both price, given core line shapes', () => {
    const e = entry('2026-11-02T12:00:00Z', 0)
    expect(legacyCost(LEGACY_CONFIG, toLegacyLine(e))).toBeCloseTo(
      costUsd('claude-sonnet-5-5', e.usage),
      12,
    )
  })

  it('uses the _unknown row for unlisted models, even ones named like Object properties', () => {
    const unknown = (700 * 5 + 200 * 0.5 + 100 * 6.25 + 50 * 25) / 1e6
    expect(legacyCost(LEGACY_CONFIG, line('claude-new'))).toBeCloseTo(unknown, 12)
    expect(legacyCost(LEGACY_CONFIG, line('constructor'))).toBeCloseTo(unknown, 12)
  })

  it('prices cache writes at the input rate when a row has none, and counts reasoning', () => {
    expect(legacyCost(LEGACY_CONFIG, line('old-model', { reasoning_tokens: 10 }))).toBeCloseTo(
      (700 * 1 + 200 * 0.2 + 100 * 1 + 60 * 2) / 1e6,
      12,
    )
  })
})

describe('LegacyLedger', () => {
  let root: string
  let ledger: LegacyLedger
  const aiLog = () => join(root, 'data', 'ai-usage.jsonl')
  const xaiLog = () => join(root, 'data', 'xai-usage.jsonl')
  const line = (time: string, source: string, completion: number) =>
    JSON.stringify({
      time,
      source,
      model: 'claude-sonnet-5-5',
      prompt_tokens: 0,
      cached_tokens: 0,
      cache_write_tokens: 0,
      completion_tokens: completion,
      reasoning_tokens: 0,
      stop: 'end_turn',
    }) + '\r\n'

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'wb-legacy-'))
    await mkdir(join(root, 'hub'))
    await mkdir(join(root, 'data'))
    // PowerShell wrote v0.1's config with a byte order mark.
    await writeFile(join(root, 'hub', 'ai-config.json'), BOM + JSON.stringify(LEGACY_CONFIG))
    ledger = new LegacyLedger(root, silentLogger())
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('treats missing logs as no spend', async () => {
    expect(await ledger.spend(new Date('2026-11-02T12:00:00Z'), 'UTC')).toEqual({
      today: 0,
      month: 0,
      total: 0,
      calls: 0,
      todayCalls: 0,
      todayBySource: {},
    })
  })

  it('sums both logs by the owner’s day and month, at v0.1 prices', async () => {
    // $10 per million output tokens: 10,000 tokens is $0.10.
    await writeFile(
      xaiLog(),
      BOM + line('2026-09-30T12:00:00.000Z', 'meal', 10_000) + 'not json\r\n',
    )
    await writeFile(
      aiLog(),
      line('2026-11-01T23:30:00.000Z', 'telegram', 20_000) +
        line('2026-11-02T08:00:00.000Z', 'meal', 30_000),
    )
    const utc = await ledger.spend(new Date('2026-11-02T12:00:00Z'), 'UTC')
    expect(utc.total).toBeCloseTo(0.6, 10)
    expect(utc.calls).toBe(3)
    expect(utc.month).toBeCloseTo(0.5, 10)
    expect(utc.today).toBeCloseTo(0.3, 10)
    expect(utc.todayBySource).toEqual({ meal: expect.closeTo(0.3, 10) as number })

    // In Tokyo the 23:30 UTC call already fell on 2 November.
    const tokyo = await ledger.spend(new Date('2026-11-02T12:00:00Z'), 'Asia/Tokyo')
    expect(tokyo.today).toBeCloseTo(0.5, 10)
    expect(Object.keys(tokyo.todayBySource).sort()).toEqual(['meal', 'telegram'])
  })

  it('appends core calls in v0.1’s exact line shape with CRLF, and counts them at their usd', async () => {
    await writeFile(aiLog(), line('2026-11-02T08:00:00.000Z', 'meal', 10_000))
    const e = entry('2026-11-02T09:00:00.000Z', 0.00219)
    await ledger.record(e)
    const text = await readFile(aiLog(), 'utf8')
    const last = text.split('\r\n').at(-2) ?? ''
    expect(text.endsWith('\r\n')).toBe(true)
    expect(Object.keys(JSON.parse(last) as object)).toEqual([
      'time',
      'source',
      'model',
      'prompt_tokens',
      'cached_tokens',
      'cache_write_tokens',
      'completion_tokens',
      'reasoning_tokens',
      'stop',
      'usd',
    ])
    expect(JSON.parse(last)).toMatchObject({
      time: '2026-11-02T09:00:00.000Z',
      source: 'core:example',
      prompt_tokens: 1000,
      cached_tokens: 200,
      cache_write_tokens: 100,
      completion_tokens: 50,
      usd: 0.00219,
    })
    const s = await ledger.spend(new Date('2026-11-02T12:00:00Z'), 'UTC')
    expect(s.todayBySource['core:example']).toBe(0.00219)
    expect(s.total).toBeCloseTo(0.1 + 0.00219, 10)
  })

  it('reads only what was appended, waits for a line to finish, and starts over if replaced', async () => {
    const now = new Date('2026-11-02T12:00:00Z')
    await writeFile(aiLog(), line('2026-11-02T08:00:00.000Z', 'meal', 10_000))
    expect((await ledger.spend(now, 'UTC')).calls).toBe(1)

    const next = line('2026-11-02T09:00:00.000Z', 'meal', 10_000)
    await appendFile(aiLog(), next.slice(0, 40))
    expect((await ledger.spend(now, 'UTC')).calls).toBe(1)
    await appendFile(aiLog(), next.slice(40))
    expect((await ledger.spend(now, 'UTC')).calls).toBe(2)

    await writeFile(aiLog(), line('2026-11-02T10:00:00.000Z', 'meal', 50_000))
    const s = await ledger.spend(now, 'UTC')
    expect([s.calls, s.total]).toEqual([1, expect.closeTo(0.5, 10) as number])
  })

  it('does not double count when read concurrently', async () => {
    await writeFile(aiLog(), line('2026-11-02T08:00:00.000Z', 'meal', 10_000))
    const now = new Date('2026-11-02T12:00:00Z')
    const all = await Promise.all([1, 2, 3].map(() => ledger.spend(now, 'UTC')))
    expect(all.map((s) => s.calls)).toEqual([1, 1, 1])
  })

  it('shares v0.1’s caps, and refuses to guess without its config', async () => {
    expect(await ledger.sharedCaps()).toEqual({ dailyUsd: 1, monthlyUsd: 5, totalUsd: 5 })
    await rm(join(root, 'hub', 'ai-config.json'))
    await expect(ledger.spend(new Date(), 'UTC')).rejects.toThrow(/v0\.1's AI prices and caps/)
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

describe('mirrored', () => {
  it('records to both, sums from the primary, and survives a failing mirror', async () => {
    const primary = new MemoryLedger()
    primary.shared = { dailyUsd: 0.5 }
    const broken: Ledger = {
      kind: 'core',
      spend: () => Promise.reject(new Error('unused')),
      record: () => Promise.reject(new Error('disk full')),
      sharedCaps: () => Promise.resolve({}),
    }
    const both = mirrored(primary, broken, silentLogger())
    await both.record(entry('2026-11-02T08:00:00Z', 0.25), 'UTC')
    expect(primary.entries).toHaveLength(1)
    expect((await both.spend(new Date('2026-11-02T12:00:00Z'), 'UTC')).today).toBe(0.25)
    expect(await both.sharedCaps()).toEqual({ dailyUsd: 0.5 })

    const copy = new MemoryLedger()
    await mirrored(new MemoryLedger(), copy, silentLogger()).record(
      entry('2026-11-02T08:00:00Z', 1),
      'UTC',
    )
    expect(copy.entries).toHaveLength(1)
  })
})
