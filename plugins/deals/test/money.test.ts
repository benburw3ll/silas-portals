import { describe, expect, it } from 'vitest'
import type { Baseline, Condition } from '../contract.ts'
import {
  bestOffer,
  deliveryFor,
  farBelow,
  formatMoney,
  landed,
  parseSize,
  rankOffers,
  savings,
  sizeOf,
  toMinor,
  unitPrice,
  yearlyOf,
} from '../server/money.ts'
import type { OfferDraft } from '../server/types.ts'

const usd = (minor: number) => ({ minor, currency: 'USD' })

const draft = (over: Partial<OfferDraft> = {}): OfferDraft => ({
  kind: 'same',
  title: 'Synthetic Oats',
  store: 'Example Mart',
  url: null,
  price: usd(1000),
  shipping: null,
  coupon: null,
  couponMinor: null,
  size: '24 oz',
  quality: 'same',
  why: 'Same product.',
  confidence: 80,
  ...over,
})

describe('minor units', () => {
  it('rounds to the currency’s own minor unit, half away from zero', () => {
    expect(toMinor(23.99, 'USD')).toBe(2399)
    expect(toMinor(1.005, 'USD')).toBe(101)
    expect(toMinor(-1.005, 'USD')).toBe(-101)
    expect(toMinor(1500, 'JPY')).toBe(1500)
    expect(toMinor(1499.5, 'JPY')).toBe(1500)
    expect(formatMoney(usd(2399))).toMatch(/23[.,]99/)
    expect(formatMoney({ minor: 1500, currency: 'JPY' })).toMatch(/1[,.\s]?500/)
  })
})

describe('parseSize', () => {
  const cases: [string, number, 'g' | 'ml' | 'each'][] = [
    ['24 oz', 680.39, 'g'],
    ['2 lb', 907.18, 'g'],
    ['500 g', 500, 'g'],
    ['1.5 kg', 1500, 'g'],
    ['16.9 fl oz', 499.79, 'ml'],
    ['6 x 500 ml', 3000, 'ml'],
    ['2 L', 2000, 'ml'],
    ['1 gal', 3785.41, 'ml'],
    ['2-pack 24 oz', 1360.78, 'g'],
    ['12 pk 12 fl oz', 4258.59, 'ml'],
    ['100 count', 100, 'each'],
    ['2 x 100', 200, 'each'],
    ['2-pack', 2, 'each'],
    ['12 rolls', 12, 'each'],
    ['Pack of 24 x 330 ml', 7920, 'ml'],
    ['pack of 6 x 1 L', 6000, 'ml'],
  ]
  it.each(cases)('reads %s', (text, amount, unit) => {
    const size = parseSize(text)
    expect(size?.unit).toBe(unit)
    expect(size?.amount).toBeCloseTo(amount, 1)
  })
  it('answers null for what it cannot read', () => {
    expect(parseSize(null)).toBeNull()
    expect(parseSize('family size')).toBeNull()
  })
})

describe('sizeOf', () => {
  it('keeps a trailing "x 24" with its measure, and reads no model number as a size', () => {
    expect(sizeOf('Example Sparkling Water 500 ml x 24')).toBe('500 ml x 24')
    expect(sizeOf('Example Sparkling Water 0.5 L × 24')).toBe('0.5 L × 24')
    expect(parseSize(sizeOf('Example Sparkling Water 500 ml x 24'))?.amount).toBe(12000)
    expect(sizeOf('Example Kibble, 5 lb Bag')).toBe('5 lb')
    expect(sizeOf('Example Case for Model X 12')).toBeNull()
  })
})

describe('landed cost and savings', () => {
  it('adds shipping, takes the coupon off and never goes below 0', () => {
    expect(landed(draft({ shipping: usd(499), couponMinor: 200 }))).toEqual(usd(1299))
    expect(landed(draft({ price: usd(300), couponMinor: 500 }))).toEqual(usd(0))
  })

  it('compares a bulk pack per like unit, for the owner’s usual pack', () => {
    const baseline: Baseline = { price: usd(1000), store: 'Example Mart', size: '24 oz' }
    // 48 oz for 16.00: 8.00 for 24 oz, 20% less.
    expect(savings(baseline, usd(1600), '48 oz', 'bulk')).toEqual({
      savings: usd(200),
      pct: 20,
    })
    // 48 oz for 24.00 is dearer per ounce.
    expect(savings(baseline, usd(2400), '3 lb', 'bulk')?.pct).toBeLessThan(0)
    expect(unitPrice(usd(1600), '48 oz')).toMatchObject({ per: '100g', currency: 'USD' })
  })

  it('gives a lower price per unit its saving per pack and per year at a 20-day cadence (#1162)', () => {
    const baseline: Baseline = { price: usd(2500), store: 'Amazon', size: '5 lb' }
    // 15 lb for 66.00 is 4.40 a pound against 5.00: 3.00 off each 5 lb, 12% less.
    const [offer] = rankOffers(
      'h1',
      baseline,
      [draft({ title: 'Example Kibble, 15 lb Bag', price: usd(6600), size: '15 lb' })],
      '2026-03-04T10:00:00.000Z',
      () => 'o1',
      20,
    )
    expect(offer).toMatchObject({ savings: usd(300), savingsPct: 12, unitPrice: { per: '100g' } })
    // 365 / 20 bags a year, each 3.00 less.
    expect(offer?.yearly).toEqual(usd(5475))
    // No cadence, or a size that can't be read: no yearly saving.
    expect(yearlyOf(baseline, usd(6600), '15 lb', null)).toBeNull()
    expect(yearlyOf(baseline, usd(6600), 'family size', 20)).toBeNull()
  })

  it('compares pack prices only for the same product, and never across currencies', () => {
    const baseline: Baseline = { price: usd(1000), store: null, size: null }
    expect(savings(baseline, usd(900), null, 'coupon')?.pct).toBe(10)
    expect(savings(baseline, usd(900), null, 'generic')).toBeNull()
    expect(savings(baseline, { minor: 900, currency: 'EUR' }, null, 'same')).toBeNull()
    expect(savings({ ...baseline, price: null }, usd(900), null, 'same')).toBeNull()
  })
})

describe('ranking', () => {
  let n = 0
  const newId = () => `o${++n}`
  const at = '2026-01-01T00:00:00.000Z'

  it('puts real savings first, then quality, foreign currency after, dearer last', () => {
    const baseline: Baseline = { price: usd(1000), store: null, size: '24 oz' }
    const offers = rankOffers(
      'h1',
      baseline,
      [
        draft({ title: 'dearer', price: usd(1200) }),
        draft({ title: 'euro', price: { minor: 500, currency: 'EUR' } }),
        draft({ title: 'ten off, comparable', price: usd(900), quality: 'comparable' }),
        draft({ title: 'ten off, same', price: usd(900) }),
        draft({ title: 'bulk', kind: 'bulk', price: usd(1600), size: '48 oz' }),
      ],
      at,
      newId,
    )
    expect(offers.map((o) => o.title)).toEqual([
      'bulk',
      'ten off, same',
      'ten off, comparable',
      'euro',
      'dearer',
    ])
    expect(offers[0]).toMatchObject({ huntId: 'h1', seenAt: at, savingsPct: 20 })
    expect(bestOffer(offers, 25)).toBeNull()
    expect(bestOffer(offers)?.title).toBe('bulk')
  })

  it('ranks by unit price with no baseline, and skips an unsure best', () => {
    const offers = rankOffers(
      'h2',
      { price: null, store: null, size: null },
      [draft({ title: 'small', price: usd(500), size: '8 oz' }), draft({ title: 'big' })],
      at,
      newId,
    )
    expect(offers.map((o) => o.title)).toEqual(['big', 'small'])
    expect(offers[0]?.savingsPct).toBeNull()

    const unsure = rankOffers(
      'h3',
      { price: usd(1000), store: null, size: '24 oz' },
      [draft({ price: usd(500), quality: 'unsure', confidence: 40 })],
      at,
      newId,
    )
    expect(bestOffer(unsure)).toBeNull()
  })

  it('ranks an offer with unknown fees after a known total within 3% of its price, and above one it clearly beats (#1165)', () => {
    const offers = rankOffers(
      'h4',
      { price: usd(599), store: null, size: '24 oz' },
      [
        draft({ title: 'platform, 2% under', store: 'Delivery Platform', price: usd(469) }),
        draft({ title: 'store, known total', store: 'Store A', price: usd(479), shipping: usd(0) }),
        draft({ title: 'platform, 6% under', store: 'Delivery Platform B', price: usd(449) }),
      ],
      at,
      newId,
    )
    expect(offers.map((o) => [o.title, o.landedKnown])).toEqual([
      ['platform, 6% under', false],
      ['store, known total', true],
      ['platform, 2% under', false],
    ])
  })

  it('ranks a used find above a new one only past its 15% margin, like for like (#1431)', () => {
    const baseline: Baseline = { price: usd(1000), store: null, size: '24 oz' }
    const rank = (used: number) =>
      rankOffers(
        'h5',
        baseline,
        [
          draft({ title: 'new', price: usd(900), shipping: usd(0) }),
          draft({ title: 'used', price: usd(used), shipping: usd(0), condition: 'used' }),
        ],
        at,
        newId,
      ).map((o) => [o.title, o.condition])
    // 8.00 is 11% under new: not past its margin, so new leads.
    expect(rank(800)).toEqual([
      ['new', 'new'],
      ['used', 'used'],
    ])
    // 7.50 is 17% under new: it leads.
    expect(rank(750)).toEqual([
      ['used', 'used'],
      ['new', 'new'],
    ])
  })

  it('keeps a new find with unknown fees ahead of a used one that is not past its margin (#1431)', () => {
    const offers = rankOffers(
      'h7',
      { price: usd(12000), store: null, size: null },
      [
        draft({ title: 'new', price: usd(10000), size: null }),
        draft({ title: 'used', price: usd(9000), shipping: usd(0), size: null, condition: 'used' }),
      ],
      at,
      newId,
    )
    // 90.00 is 10% under new: the unknown-fees guard must not put it first.
    expect(offers.map((o) => o.title)).toEqual(['new', 'used'])
    expect(bestOffer(offers)?.title).toBe('new')
  })

  it('ranks one product with no pack size and no price to beat by what it costs, the sure finds first (#1431)', () => {
    const one = (title: string, minor: number, over: Partial<OfferDraft> = {}) =>
      draft({ title, price: usd(minor), shipping: usd(0), size: null, ...over })
    const rank = (used: number) =>
      rankOffers(
        'h8',
        { price: null, store: null, size: null },
        [
          one('new', 20000, { confidence: 90 }),
          one('used', used, { condition: 'used' }),
          one('unsure bargain', 5000, { condition: 'used', confidence: 45 }),
        ],
        at,
        newId,
      ).map((o) => o.title)
    // Far under new: the used find leads, and the one the hunt is not sure of never does.
    expect(rank(11000)).toEqual(['used', 'new', 'unsure bargain'])
    // 5% under new is not past the used margin: new leads.
    expect(rank(19000)).toEqual(['new', 'used', 'unsure bargain'])
  })

  it('passes over a second-hand find in bestOffer() when it saves less than its margin (#1431)', () => {
    const baseline: Baseline = { price: usd(1000), store: null, size: '24 oz' }
    const one = (minor: number, condition: Condition) =>
      rankOffers('h6', baseline, [draft({ price: usd(minor), condition })], at, newId)
    // Refurbished must save 10%: 8% does not, 12% does; new counts from the first cent.
    const [refurb] = one(920, 'refurbished')
    const [plain] = one(980, 'new')
    if (refurb === undefined || plain === undefined) throw new Error('no offers')
    expect(bestOffer([refurb])).toBeNull()
    expect(bestOffer([refurb, plain])).toBe(plain)
    expect(bestOffer(one(880, 'refurbished'))?.condition).toBe('refurbished')
  })
})

describe('too good to be true (#1431)', () => {
  const baseline: Baseline = { price: usd(1000), store: null, size: '24 oz' }

  it('leaves out a new find under half the median of the others, unless its page confirmed it', () => {
    const others = [
      draft({ store: 'Store A', price: usd(900) }),
      draft({ store: 'Store B', price: usd(950) }),
      // A bigger pack compares per like unit: 48 oz for 18.00 is 9.00 for 24 oz.
      draft({ store: 'Store C', price: usd(1800), size: '48 oz' }),
    ]
    const cheap = draft({ store: 'Doubtful Shop', price: usd(400) })
    const left = farBelow([...others, cheap], baseline)
    expect(left.leftOut).toBe(1)
    expect(left.finds.map((d) => d.store)).toEqual(['Store A', 'Store B', 'Store C'])
    // Confirmed on its own page, or second-hand: it stays.
    const confirmed = { ...cheap, checkedAt: '2026-01-01T00:00:00.000Z' }
    expect(farBelow([...others, confirmed], baseline).leftOut).toBe(0)
    expect(farBelow([...others, { ...cheap, condition: 'used' }], baseline).leftOut).toBe(0)
  })

  it('measures against what the owner pays with fewer than two others, and keeps what does not compare', () => {
    const cheap = draft({ store: 'Doubtful Shop', price: usd(450) })
    expect(farBelow([cheap], baseline).leftOut).toBe(1)
    expect(farBelow([draft({ price: usd(550) })], baseline).leftOut).toBe(0)
    expect(farBelow([cheap], { ...baseline, price: null }).leftOut).toBe(0)
    expect(farBelow([{ ...cheap, size: 'family size' }], baseline).leftOut).toBe(0)
  })
})

describe('delivery by the store’s rules (#1165)', () => {
  const rule = { min: usd(3500), fee: usd(599), memberFree: false }

  it('is free at or over the minimum, and the fee and how far under it below', () => {
    expect(deliveryFor(usd(3500), null, rule)).toEqual({ shipping: usd(0), shortOfFree: null })
    expect(deliveryFor(usd(3200), null, rule)).toEqual({
      shipping: usd(599),
      shortOfFree: usd(300),
    })
    // A minimum from the page, no fee known: delivery stays unknown, and so does the total.
    expect(deliveryFor(usd(3000), null, { ...rule, min: usd(4900), fee: null })).toEqual({
      shipping: null,
      shortOfFree: usd(1900),
    })
    // A membership the owner holds makes it free; no rule leaves it as the find said.
    expect(deliveryFor(usd(1000), null, { ...rule, memberFree: true }).shipping).toEqual(usd(0))
    expect(deliveryFor(usd(1000), null, { min: null, fee: null, memberFree: false })).toEqual({
      shipping: null,
      shortOfFree: null,
    })
  })
})
