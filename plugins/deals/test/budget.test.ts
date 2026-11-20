import type { AiUsageStatus } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { budgetOf, fits, huntCeilingUsd } from '../server/budget.ts'

const usage = (over: Partial<AiUsageStatus> = {}, deals = 0): AiUsageStatus => ({
  today: deals,
  month: deals,
  total: deals,
  todayCalls: 0,
  todayBySource: deals > 0 ? { 'core:deals': deals } : {},
  caps: { dailyUsd: 1, monthlyUsd: 15, totalUsd: null, callerDailyUsd: 0.5, warnPct: 80 },
  ...over,
})

describe('hunt ceilings', () => {
  it('prices a deep hunt above a quick one, and generics as an extra angle', () => {
    const quick = huntCeilingUsd('quick', true)
    expect(quick).toBeGreaterThan(0.03)
    expect(quick).toBeLessThan(0.25)
    expect(huntCeilingUsd('quick', false)).toBeLessThan(quick)
    expect(huntCeilingUsd('deep', true)).toBeGreaterThan(quick)
  })
})

describe('budgetOf', () => {
  it('takes the tightest of the caps, never below 0', () => {
    const b = budgetOf(usage({}, 0.2))
    expect(b.todayUsd).toBe(0.2)
    expect(b.leftUsd).toBeCloseTo(0.3) // the portal's 0.50 a day
    expect(b.quickHuntsLeft).toBe(Math.floor(0.3 / huntCeilingUsd('quick', true)))

    expect(budgetOf(usage({ today: 1.2 })).leftUsd).toBe(0) // the whole day spent elsewhere
    expect(budgetOf(usage({ month: 14.9 })).leftUsd).toBeCloseTo(0.1)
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
