import { describe, expect, it } from 'vitest'
import { find } from '../contract.ts'
import { anglesFor, PLANS, planWords, type Angle } from '../server/plan.ts'

describe('hunt plans', () => {
  it('runs stores and coupons for an exact brand by default, and opens up to three pages (#1167)', () => {
    expect(anglesFor('quick', false)).toEqual(['stores', 'coupons'])
    expect(anglesFor('quick', true)).toEqual(['stores', 'coupons', 'generics'])
    expect(PLANS.quick.check.pages).toBe(3)
    expect(PLANS.quick.check.model).toBe('claude-haiku-5-5')
    expect(PLANS.quick.searches).toBe(3)
  })

  it('searches everywhere when it searches hard: seven angles, four searches each, and up to six pages (#1431)', () => {
    expect(anglesFor('deep', true)).toEqual([
      'stores',
      'coupons',
      'bulk',
      'generics',
      'used',
      'refurb',
      'odd',
    ])
    // The exact brand drops only the generics.
    expect(anglesFor('deep', false)).toEqual(['stores', 'coupons', 'bulk', 'used', 'refurb', 'odd'])
    expect(PLANS.deep.searches).toBe(4)
    expect(PLANS.deep.check.pages).toBe(6)
    expect(PLANS.deep.check.model).toBe('claude-haiku-5-5')
  })
})

/** How the words name each angle. */
const NAMED: Readonly<Record<Angle, RegExp>> = {
  stores: /other stores/,
  coupons: /coupons/,
  bulk: /bigger packs/,
  generics: /generic versions/,
  used: /used listings/,
  refurb: /refurbished and open-box stock/,
  odd: /outlets, liquidation and small shops/,
}

describe('what a hunt says it runs (#1167)', () => {
  it("deals.find's description names what each depth runs", () => {
    const [quick = '', deep = ''] = find.description.split(/\bdeep\b/)
    for (const angle of anglesFor('quick', true)) expect(quick).toMatch(NAMED[angle])
    expect(quick).not.toMatch(NAMED.bulk)
    expect(quick).toMatch(/top three finds' own pages/)
    // What searching hard adds, and the six pages it opens (#1431).
    const more = anglesFor('deep', true).filter((a) => !anglesFor('quick', true).includes(a))
    expect(more).toEqual(['bulk', 'used', 'refurb', 'odd'])
    for (const angle of more) {
      expect(quick).not.toMatch(NAMED[angle])
      expect(deep).toMatch(NAMED[angle])
    }
    expect(deep).toMatch(/top six finds' own pages/)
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
