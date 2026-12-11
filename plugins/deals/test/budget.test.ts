import type { AiEstimate, AiUsageStatus } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { describe, expect, it } from 'vitest'
import { MAX_SHOP_LIST, MAX_WISHES } from '../contract.ts'
import { budgetOf, fits, huntCalls, huntCeilingUsd, webPrompt } from '../server/budget.ts'
import { runHunt, STRUCTURE_SCHEMA_CHARS } from '../server/hunt.ts'
import { anglesFor, PLANS } from '../server/plan.ts'
import { countedTokens, MAX_CHECK_URL } from '../server/prompts.ts'
import type { ShoppingFacts } from '../server/types.ts'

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

  it('leaves room in the default day for three quick hunts, or one deep one that searches everywhere (#1167, #1431)', async () => {
    const quick = await huntCeilingUsd(ai, 'quick', true)
    const deep = await huntCeilingUsd(ai, 'deep', true)
    expect((await budgetOf(usage(), ai)).quickHuntsLeft).toBe(3)
    expect(fits(usage(), 3 * quick, { sweep: false })).toEqual({ ok: true })
    // A deep hunt reserves most of the portal's $0.50 day, so a quick one no longer fits beside it.
    expect(deep).toBeLessThan(0.5)
    expect(fits(usage(), deep, { sweep: false })).toEqual({ ok: true })
    expect(fits(usage(), quick + deep, { sweep: false }).ok).toBe(false)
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

  it('keeps every call of both plans within its price and under the long-context line, with the longest prompts the owner can give (#1167)', async () => {
    const many = (word: string, n: number, len: number): string[] =>
      Array.from({ length: n }, (_, i) => `${word} ${String(i)} `.padEnd(len, 'x'))
    const shopping: ShoppingFacts = {
      stores: many('Store', MAX_SHOP_LIST, 80).map((name, i) => ({
        name,
        shops: i % 2 === 0,
        ordered: true,
        freeDeliveryMin: null,
        delivery: null,
        pickup: false,
        right: i % 3 === 0 ? 2 : 0,
        wrong: i % 3 === 1 ? 2 : 0,
        beaten: 0,
      })),
      orderedAt: [],
      memberships: many('Club', MAX_SHOP_LIST, 80),
      pickup: false,
      area: 'A'.repeat(80),
      wishes: many('Wish', MAX_WISHES, 160),
      cashback: many('Portal', MAX_SHOP_LIST, 80),
      cards: many('Card', MAX_SHOP_LIST, 80),
    }
    // The longest links the page checks open, many more than the structuring call may list.
    const sources = Array.from({ length: 80 }, (_, i) => ({
      url: `https://shop-${String(i)}.example/p/`.padEnd(MAX_CHECK_URL, 'x'),
      title: 'A product',
    }))
    const offer = (i: number) => ({
      kind: 'same',
      condition: 'new',
      title: 'T'.repeat(300),
      store: 'S'.repeat(80),
      url: sources[i]?.url ?? null,
      currency: 'USD',
      price: 4 + i / 100,
      shipping: 0,
      freeShipMin: null,
      freeShipWith: null,
      coupon: null,
      discounts: [],
      priceIncludesCoupon: false,
      size: 'Z'.repeat(60),
      quality: 'same',
      why: 'Why.',
      confidence: 90,
    })
    for (const depth of ['quick', 'deep'] as const) {
      const f = fakeContext({
        // Each angle's notes as long as its reply may be.
        reply: (r) => ({
          text: 'n'.repeat(r.maxTokens * 3),
          web: { searches: r.web?.maxSearches ?? 0, fetches: 0, sources },
        }),
        json: () => ({
          summary: 'Found.',
          product: null,
          offers: Array.from({ length: 12 }, (_, i) => offer(i)),
        }),
      })
      await runHunt(
        {
          id: 'h1',
          query: 'Q'.repeat(300),
          depth,
          generics: true,
          baseline: {
            price: { minor: 599, currency: 'USD' },
            store: 'S'.repeat(80),
            size: '24 oz',
          },
          avoid: many('avoid', 20, 80),
          wrong: many('wrong', 50, 200),
          shopping,
          // The owner's own finds (#1169), as long as they can be.
          found: many('Store', 3, 80).map((store) => ({
            store,
            price: { minor: 2700, currency: 'USD' },
            coupon: 'C'.repeat(120),
            day: '2026-03-01',
          })),
        },
        f.ctx,
      )
      const [angle, structure, check] = huntCalls(depth, true).map((c) => c.estimate)
      expect(f.asked.map((r) => r.web?.maxSearches ?? 'json')).toEqual([
        ...anglesFor(depth, true).map(() => PLANS[depth].searches),
        'json',
        // One page check per top find (#1167).
        ...Array.from({ length: PLANS[depth].check.pages }, () => 0),
      ])
      for (const r of f.asked) {
        const chars =
          (r.system?.length ?? 0) +
          r.messages.reduce((n, m) => n + (typeof m.content === 'string' ? m.content.length : 0), 0)
        if (r.web === undefined) {
          const own = countedTokens(chars, false) + countedTokens(STRUCTURE_SCHEMA_CHARS, false)
          expect(own).toBeLessThanOrEqual(structure?.promptTokens ?? 0)
          continue
        }
        // Core's worst case for this call, with its prompt as core may count it.
        const steps = r.web.maxSearches + (r.web.maxFetches ?? 0)
        const worst = webPrompt(steps, r.maxTokens, countedTokens(chars, true))
        const priced = r.web.maxSearches === 0 ? check : angle
        expect(worst).toBeLessThanOrEqual(priced?.promptTokens ?? 0)
      }
      for (const e of [angle, structure, check]) expect(e?.promptTokens).toBeLessThan(100_000)
    }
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
    // More than a whole day may: no wait makes room, so the hunts job fails it (never).
    expect(tooBig).toMatchObject({ ok: false, never: true })
    if (!tooBig.ok) expect(tooBig.reason).toMatch(/more than Deals may spend on it in a day/)
  })
})
