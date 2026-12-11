import { afterEach, describe, expect, it } from 'vitest'
import { CAP_LIMITS, DEFAULT_CAPS, readCaps } from '../src/ai/caps.ts'
import { SqliteLedger } from '../src/ai/ledger.ts'
import { startCore } from '../src/core.ts'
import { setCaps, showCaps } from '../src/ops/ai.ts'
import { examplePlugin, tempHome, testApp, testConfig } from './helpers.ts'

const spentToday = (usd: number) => ({
  at: new Date(),
  source: 'core:other',
  model: 'claude-haiku-5-5' as const,
  usage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
  usd,
  stop: 'end_turn' as const,
  estimated: false,
})

describe('the AI caps setting', () => {
  it('reads a stored row field by field: a bad field is its default, never no cap', () => {
    expect(readCaps(undefined)).toEqual(DEFAULT_CAPS)
    expect(readCaps('garbage')).toEqual(DEFAULT_CAPS)
    // The total's default is no cap, so a stored total that doesn't fit is the tightest cap that
    // does, never none (a lowered limit, a row edited by hand).
    expect(
      readCaps({
        dailyUsd: null,
        monthlyUsd: -3,
        totalUsd: 'none',
        callerDailyUsd: Infinity,
        warnPct: 0,
      }),
    ).toEqual({ ...DEFAULT_CAPS, totalUsd: CAP_LIMITS.totalUsd })
    expect(readCaps({ totalUsd: CAP_LIMITS.totalUsd + 1000 }).totalUsd).toBe(CAP_LIMITS.totalUsd)
    // Only a stored null, or no total at all, is no lifetime cap.
    expect(readCaps({ totalUsd: null }).totalUsd).toBeNull()
    expect(readCaps({ dailyUsd: 0.25, totalUsd: 40, warnPct: 50 })).toEqual({
      ...DEFAULT_CAPS,
      dailyUsd: 0.25,
      totalUsd: 40,
      warnPct: 50,
    })
    // A daily cap above the monthly one never counts above it.
    expect(readCaps({ dailyUsd: 5, monthlyUsd: 2 })).toMatchObject({ dailyUsd: 2, monthlyUsd: 2 })
  })

  it('only admins see and change it, every change is checked, and the next call uses it', async () => {
    const t = await testApp()
    const widget = (await t.tokens.create('widget:example', ['plugin:example'])).token
    expect((await t.call('GET', '/v1/ai/caps', { token: widget })).status).toBe(403)
    expect(
      (await t.call('PATCH', '/v1/ai/caps', { token: widget, body: { dailyUsd: 2 } })).status,
    ).toBe(403)
    expect(await (await t.call('GET', '/v1/ai/caps', { token: t.admin })).json()).toEqual(
      DEFAULT_CAPS,
    )

    for (const body of [
      { dailyUsd: 20 }, // above the monthly cap
      { dailyUsd: -1 },
      { monthlyUsd: null }, // only the total may be "none"
      { warnPct: 0 },
      { totalUsd: 1e9 },
      { lifetime: 1 },
    ]) {
      const res = await t.call('PATCH', '/v1/ai/caps', { token: t.admin, body })
      expect(res.status, JSON.stringify(body)).toBe(400)
    }

    // The day's cap is spent, so a call is refused; raising it lets the next one through.
    await new SqliteLedger(t.db).record(spentToday(1), 'UTC')
    const ask = () =>
      t.call('POST', '/v1/actions/example.ask', { token: t.admin, body: { question: 'Hi?' } })
    expect((await ask()).status).toBe(429)
    const res = await t.call('PATCH', '/v1/ai/caps', { token: t.admin, body: { dailyUsd: 2 } })
    expect(await res.json()).toEqual({ ...DEFAULT_CAPS, dailyUsd: 2 })
    expect((await ask()).status).toBe(200)
  })

  it('reaches a plugin read-only: its context has no way to change the caps', async () => {
    const t = await testApp()
    const { ai } = t.host.context('example', new AbortController().signal)
    // `estimateUsd` only reads core's prices (#1153): no call, no ledger row, nothing to set.
    expect(Object.keys(ai).sort()).toEqual(['ask', 'askJson', 'estimateUsd', 'usage'])
    const seen = await ai.usage()
    expect(seen.caps).toEqual({
      dailyUsd: 1,
      monthlyUsd: 15,
      totalUsd: null,
      callerDailyUsd: 0.5,
      warnPct: 80,
    })
    seen.caps.dailyUsd = 50
    expect((await ai.usage()).caps.dailyUsd).toBe(1)
    expect(await (await t.call('GET', '/v1/ai/caps', { token: t.admin })).json()).toEqual(
      DEFAULT_CAPS,
    )
  })
})

describe('cli ai caps', () => {
  let cleanup: (() => Promise<void>) | undefined
  afterEach(async () => {
    await cleanup?.()
    cleanup = undefined
  })

  it('shows the caps and changes them, refusing what does not fit', async () => {
    const home = await tempHome()
    cleanup = home.cleanup
    const config = testConfig(home.home)
    const core = await startCore(config, { stdout: false, plugins: [examplePlugin] })
    await core.stop('test')

    expect(await showCaps(config)).toEqual(DEFAULT_CAPS)
    const { before, after } = await setCaps(config, ['monthly=20', 'total=40', 'warn=70'])
    expect(before).toEqual(DEFAULT_CAPS)
    expect(after).toEqual({ ...DEFAULT_CAPS, monthlyUsd: 20, totalUsd: 40, warnPct: 70 })
    expect((await setCaps(config, ['total=none'])).after.totalUsd).toBeNull()

    await expect(setCaps(config, ['daily=abc'])).rejects.toThrow(/isn't a number/)
    await expect(setCaps(config, ['daily=none'])).rejects.toThrow(/Only the total cap/)
    await expect(setCaps(config, ['daily=25'])).rejects.toThrow(/may not be above the monthly/)
    await expect(setCaps(config, ['lifetime=1'])).rejects.toThrow(/isn't a cap change/)
    expect(await showCaps(config)).toEqual({ ...DEFAULT_CAPS, monthlyUsd: 20, warnPct: 70 })
  })
})
