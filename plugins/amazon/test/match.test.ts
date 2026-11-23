import { describe, expect, it } from 'vitest'
import { bestUsual, productTerms, rankUsual, type Product } from '../server/match.ts'

const product = (asin: string, name: string, times: number, units = times): Product => ({
  asin,
  name,
  times,
  units,
  lastAt: '2024-01-01T00:00:00.000Z',
  lastPriceMinor: null,
  currency: null,
  almBrand: null,
})

// Invented products.
const CROWNS = product('B000000001', 'Example Organic Broccoli Crowns, 12 oz', 3)
const FLORETS = product('B000000002', 'Example Broccoli Florets, 1 lb', 8)
const OAT_MILK = product('B000000003', 'Example Oat Milk, Original, 64 fl oz', 2)
const MILK = product('B000000004', 'Example Whole Milk, 1 Gallon', 10)
const BERRIES = product('B000000005', 'Example Mixed Berries, Frozen, Pack of 6', 1)
const TOMATOES = product('B000000006', 'Example Cherry Tomatoes, 1 Pint', 4)
const PEAS = product('B000000007', 'Example Frozen Peas, 16 oz', 5)
const ALL = [CROWNS, FLORETS, OAT_MILK, MILK, BERRIES, TOMATOES, PEAS]

const asins = (query: string, limit = 10): string[] =>
  rankUsual(query, ALL, limit).map((p) => p.asin)

describe('rankUsual', () => {
  it('finds broccoli from a misspelling, the most bought first', () => {
    for (const q of ['brocolli', 'brocoli', 'Broccoli', '5 brocolli']) {
      expect(asins(q)).toEqual([FLORETS.asin, CROWNS.asin])
    }
    expect(asins('brocolli', 1)).toEqual([FLORETS.asin])
  })

  it('needs every word: "oat milk" is never the plain milk', () => {
    expect(asins('oat milk')).toEqual([OAT_MILK.asin])
    expect(asins('milk')).toEqual([MILK.asin, OAT_MILK.asin])
  })

  it('folds plurals, and lets "organic" pick but never match alone', () => {
    expect(asins('berry')).toEqual([BERRIES.asin])
    expect(asins('tomato')).toEqual([TOMATOES.asin])
    expect(asins('broccoli crown')).toEqual([CROWNS.asin])
    expect(asins('organic broccoli')).toEqual([CROWNS.asin, FLORETS.asin])
    expect(asins('organic')).toEqual([])
    expect(asins('pears')).toEqual([])
    expect(asins('cereal')).toEqual([])
  })

  it('allows no edit on short words, and edits only when nothing matches as written', () => {
    const shelf = [
      product('B000000011', 'Example Tomato Paste, 6 oz', 3),
      product('B000000012', 'Example Floor Cleaner Spray, 32 fl oz', 3),
      product('B000000013', 'Example Vanilla Wafer Cookies, 11 oz', 3),
      product('B000000014', 'Example Salted Butter, 1 lb', 1),
      product('B000000015', 'Example Pancake Batter Mix, 2 lb', 9),
      FLORETS,
    ]
    const on = (q: string): string[] => rankUsual(q, shelf, 10).map((p) => p.asin)
    for (const q of ['pasta', 'flour', 'water']) expect(on(q)).toEqual([])
    expect(on('brocolli')).toEqual([FLORETS.asin])
    expect(on('butter')).toEqual(['B000000014'])
  })

  it('prefers the product named for the word: milk is the milk, not the milk chocolate', () => {
    const shelf = [
      product('B000000021', 'Example Milk Chocolate Bar, 3.5 oz', 9),
      product('B000000022', 'Example Whole Milk, 1 gal', 3),
      OAT_MILK,
    ]
    const on = (q: string): string[] => rankUsual(q, shelf, 10).map((p) => p.asin)
    expect(on('milk')).toEqual(['B000000022', OAT_MILK.asin, 'B000000021'])
    expect(on('oat milk')).toEqual([OAT_MILK.asin])
  })

  it('puts the product with that ASIN first', () => {
    expect(asins('b000000006')).toEqual([TOMATOES.asin])
  })
})

describe('bestUsual (#1132)', () => {
  const RICE_CAKES = product('B000000031', 'Example Lightly Salted Rice Cakes, 4.9 oz', 6)
  const CHOCOLATE = product('B000000032', 'Example Milk Chocolate Bar, 3.5 oz', 4)
  const shelf = [...ALL, RICE_CAKES, CHOCOLATE]
  const best = (q: string) => {
    const found = bestUsual(q, shelf)
    return found === null ? null : [found.product.asin, found.full]
  }

  it('takes a word that only begins a name word for no full match', () => {
    expect(best('salt')).toEqual([RICE_CAKES.asin, false])
    expect(best('choc')).toEqual([CHOCOLATE.asin, false])
    // The prefix rule still lists it where Silas or the owner chooses.
    expect(rankUsual('choc', shelf, 5).map((p) => p.asin)).toEqual([CHOCOLATE.asin])
    // The last word the head of the name: it is that thing.
    expect(best('choc bar')).toEqual([CHOCOLATE.asin, true])
    expect(best('rice cake')).toEqual([RICE_CAKES.asin, true])
    expect(best('cereal')).toBeNull()
  })

  it('takes an exact word, a plural, a typo and an ASIN for full', () => {
    expect(best('broccoli')).toEqual([FLORETS.asin, true])
    expect(best('oat milk')).toEqual([OAT_MILK.asin, true])
    expect(best('tomato')).toEqual([TOMATOES.asin, true])
    expect(best('brocolli')).toEqual([FLORETS.asin, true])
    expect(best('b000000007')).toEqual([PEAS.asin, true])
  })
})

describe('productTerms', () => {
  it('gives words and pairs, no sizes, numbers or marketing words, at most max', () => {
    const terms = productTerms(
      ALL.map((p) => p.name),
      100,
    )
    expect(terms).toEqual(expect.arrayContaining(['broccoli', 'oat milk', 'milk', 'tomatoes']))
    for (const noise of ['organic', 'original', '12', 'oz', 'pack', 'example organic'])
      expect(terms).not.toContain(noise)
    // "broccoli" is in two products: it outranks words in one.
    expect(terms.indexOf('broccoli')).toBeLessThan(terms.indexOf('tomatoes'))
    expect(
      productTerms(
        ALL.map((p) => p.name),
        3,
      ),
    ).toHaveLength(3)
  })
})
