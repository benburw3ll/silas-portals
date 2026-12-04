import type { AiEstimate, AiUsageStatus } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { describe, expect, it } from 'vitest'
import { budgetOf, fits, huntCalls, huntCeilingUsd } from '../server/budget.ts'

const usage = (over: Partial<AiUsageStatus> = {}, deals = 0): AiUsageStatus => ({
  today: deals,
  month: deals,
  total: deals,
  todayCalls: 0,
  todayBySource: deals > 0 ? { 'core:deals': deals } : {},
  caps: { dailyUsd: 1, monthlyUsd: 15, totalUsd: null, callerDailyUsd: 0.5, warnPct: 80 },
  ...over,
})

/** Core's estimate as the fake context gives it: today's prices. */
const { ai } = fakeContext().ctx

describe('hunt ceilings', () => {
  it('prices a deep hunt above a quick one, and generics as an extra angle', async () => {
    const quick = await huntCeilingUsd(ai, 'quick', true)
    expect(quick).toBeGreaterThan(0.03)
    expect(quick).toBeLessThan(0.25)
    expect(await huntCeilingUsd(ai, 'quick', false)).toBeLessThan(quick)
    expect(await huntCeilingUsd(ai, 'deep', true)).toBeGreaterThan(quick)
  })

  it('leaves room in the default day for four quick hunts, or a quick one and a deep one (#1167)', async () => {
    const quick = await huntCeilingUsd(ai, 'quick', true)
    expect((await budgetOf(usage(), ai)).quickHuntsLeft).toBe(4)
    const both = quick + (await huntCeilingUsd(ai, 'deep', true))
    expect(fits(usage(), both, { sweep: false })).toEqual({ ok: true })
    // The sweep's quick hunt fits in the half of the portal's day it may use.
    expect(fits(usage(), quick, { sweep: true })).toEqual({ ok: true })
  })

  it('prices the page check, and keeps every call under the long-context line (#1167)', async () => {
    for (const depth of ['quick', 'deep'] as const) {
      const calls = huntCalls(depth, true)
      expect(calls.at(-1)?.estimate).toMatchObject({ model: 'claude-haiku-5-5' })
      expect(calls.at(-1)?.estimate.searches).toBeUndefined()
      for (const { estimate } of calls) expect(estimate.promptTokens).toBeLessThan(100_000)
    }
    const { ctx } = fakeContext({ estimate: (e) => (e.searches === undefined ? 0 : 1) })
    // Only the angles search: a quick hunt with generics runs three.
    expect(await huntCeilingUsd(ctx.ai, 'quick', true)).toBe(3)
  })

  it("follows core's price for the hunt's models, with no table of its own (#1153)", async () => {
    /** A stubbed price per million tokens, the same for every model, and a cent a search. */
    const priced =
      (input: number, output: number) =>
      ({ promptTokens, outputTokens, searches }: AiEstimate): number =>
        (promptTokens * input + outputTokens * output) / 1e6 + (searches ?? 0) * 0.01
    const at = (input: number, output: number) =>
      huntCeilingUsd(fakeContext({ estimate: priced(input, output) }).ctx.ai, 'quick', true)
    const today = await at(0.1, 0.5)
    expect(await at(0.2, 0.5)).toBeGreaterThan(today)
    expect(await at(0.1, 1)).toBeGreaterThan(today)
    // And so does how many quick hunts the day's room holds.
    const dearer = fakeContext({ estimate: priced(1, 5) }).ctx.ai
    const room = usage({}, 0.2)
    expect((await budgetOf(room, dearer)).quickHuntsLeft).toBeLessThan(
      (await budgetOf(room, ai)).quickHuntsLeft,
    )
  })
})

describe('budgetOf', () => {
  it('takes the tightest of the caps, never below 0', async () => {
    const b = await budgetOf(usage({}, 0.2), ai)
    expect(b.todayUsd).toBe(0.2)
    expect(b.leftUsd).toBeCloseTo(0.3) // the portal's 0.50 a day
    expect(b.quickHuntsLeft).toBe(Math.floor(0.3 / (await huntCeilingUsd(ai, 'quick', true))))

    expect((await budgetOf(usage({ today: 1.2 }), ai)).leftUsd).toBe(0) // the whole day spent elsewhere
    expect((await budgetOf(usage({ month: 14.9 }), ai)).leftUsd).toBeCloseTo(0.1)
  })
})

describe('fits', () => {
  it('lets the owner’s asks use the portal’s day, and the sweep only half of it', () => {
    const u = usage({}, 0.2) // 0.30 left
    expect(fits(u, 0.1, { sweep: false })).toEqual({ ok: true })
    expect(fits(u, 0.1, { sweep: true }).ok).toBe(false) // 0.30 - 0.25 kept = 0.05
    expect(fits(usage(), 0.2, { sweep: true })).toEqual({ ok: true })
  })

  it('says why in plain words', () => {
    const spent = fits(usage({}, 0.5), 0.05, { sweep: false })
    expect(spent).toEqual({
      ok: false,
      reason: "Today's AI budget for Deals is spent, so this waits for tomorrow.",
    })
    const tooBig = fits(usage(), 0.8, { sweep: false })
    expect(tooBig.ok).toBe(false)
    if (!tooBig.ok) expect(tooBig.reason).toMatch(/more than Deals may spend on it in a day/)
  })
})
