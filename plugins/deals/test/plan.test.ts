import { describe, expect, it } from 'vitest'
import { find } from '../contract.ts'
import { anglesFor, PLANS, planWords, type Angle } from '../server/plan.ts'

describe('hunt plans', () => {
  it('runs stores and coupons for an exact brand by default, and opens up to three pages (#1167)', () => {
    expect(anglesFor('quick', false)).toEqual(['stores', 'coupons'])
    expect(anglesFor('quick', true)).toEqual(['stores', 'coupons', 'generics'])
    expect(PLANS.quick.check.pages).toBe(3)
    expect(PLANS.quick.check.model).toBe('claude-haiku-5-5')
    // A deep hunt adds bigger packs and more searches, and checks the same pages.
    expect(anglesFor('deep', false)).toEqual(['stores', 'coupons', 'bulk'])
    expect(PLANS.deep.searches).toBeGreaterThan(PLANS.quick.searches)
    expect(PLANS.deep.check.pages).toBe(3)
  })
})

/** How the words name each angle. */
const NAMED: Readonly<Record<Angle, RegExp>> = {
  stores: /other stores/,
  coupons: /coupons/,
  bulk: /bigger packs/,
  generics: /generic versions/,
}

describe('what a hunt says it runs (#1167)', () => {
  it("deals.find's description names what each depth runs", () => {
    const [quick = '', deep = ''] = find.description.split(/\bdeep\b/)
    for (const angle of anglesFor('quick', true)) expect(quick).toMatch(NAMED[angle])
    expect(quick).not.toMatch(NAMED.bulk)
    expect(quick).toMatch(/top three finds' own pages/)
    expect(deep).toMatch(NAMED.bulk)
  })

  it('a reply names only what the plan runs, so it never promises coupons it did not search', () => {
    expect(planWords(anglesFor('quick', false), PLANS.quick.check.pages)).toBe(
      "It searches other stores and coupons, then opens the top 3 finds' own pages to confirm price, size and stock.",
    )
    const storesOnly = planWords(['stores'], 0)
    expect(storesOnly).toBe('It searches other stores.')
    expect(storesOnly).not.toMatch(/coupon|page/)
  })
})
