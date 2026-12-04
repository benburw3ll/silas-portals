// What a product is (#1040): the hand-written product page (an invented product, in the shape of
// Amazon's public product page, unverified on a real one) parses into amazon.product's answer,
// and a sign-in stops the reading as it stops any read. A fake browser and a fake clock. Its clip
// coupon, Subscribe & Save and sizes (#1163) come from a second invented page, as unverified.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { product } from '../contract.ts'
import { deliveryOf, pageKind } from '../server/pages.ts'
import { parseProduct } from '../server/product-page.ts'
import { amazonPlugin } from '../server/index.ts'
import { STOP_TEXT } from '../server/reading.ts'
import { fixture } from './fixtures.ts'

const plugin = amazonPlugin({ fetchPicture: () => Promise.reject(new Error('no pictures here')) })
const PRODUCT = fixture('product.html')
/** An invented product with a clip coupon, Subscribe & Save and seven sizes (#1163). */
const KIBBLE = fixture('product-kibble.html')

const read = async (page: (url: string) => { url: string; html: string }, asins: string[]) => {
  const fake = fakeContext({
    now: new Date('2026-04-02T12:00:00.000Z'),
    db: testDb(plugin.migrations),
    wants: { store: 'amazon.com' },
    browser: { state: { linked: true, allowed: ['www.amazon.com'] }, page },
  })
  const action = plugin.actions.find((a) => a.contract === product)
  const out = product.output.parse(await action?.run(product.input.parse({ asins }), fake.ctx))
  return { out, fetched: fake.fetched }
}

describe('amazon.product', () => {
  it("reads a product's page into what it is, its regular price and its deal", async () => {
    expect(pageKind(PRODUCT)).toBe('product')
    const page = parseProduct(PRODUCT, 'USD')
    // Five lines at most, the hidden one left out, each cut to 160.
    expect(page?.about).toHaveLength(5)
    expect(page?.about[1]?.length).toBeLessThanOrEqual(160)
    expect(page?.about[1]?.endsWith('…')).toBe(true)
    expect(page?.about).not.toContain('Example fitment line that the page hides')

    const { out, fetched } = await read((url) => ({ url, html: PRODUCT }), ['B0EXSTAND1'])
    expect(fetched).toEqual(['https://www.amazon.com/dp/B0EXSTAND1'])
    expect(out.note).toBeNull()
    expect(out.products).toEqual([
      {
        asin: 'B0EXSTAND1',
        url: 'https://www.amazon.com/dp/B0EXSTAND1',
        name: 'Example Aluminium Phone Stand, Adjustable',
        about: page?.about,
        brand: 'Examplecraft',
        price: { minor: 1299, currency: 'USD' },
        listPrice: { minor: 1999, currency: 'USD' },
        deal: 'Limited time deal',
        rating: 4.6,
        ratings: 1234,
        delivery: 'FREE delivery Example day, Example month 7',
        inStock: true,
        // A page with no coupon, no Subscribe & Save and no size picker (#1163).
        coupon: null,
        subscribe: null,
        sizes: [],
      },
    ])
  })

  it('reads the clip coupon, Subscribe & Save and up to six sizes, never from another product', async () => {
    const { out } = await read((url) => ({ url, html: KIBBLE }), ['B0EXKIBBL2'])
    const usd = (minor: number) => ({ minor, currency: 'USD' })
    const [kibble] = out.products
    expect(kibble?.price).toEqual(usd(2499))
    expect(kibble?.coupon).toEqual({ text: 'Apply $2.00 coupon', amount: usd(200), pct: null })
    expect(kibble?.subscribe).toEqual({ price: usd(2374), pct: 5 })
    // Seven on the page, six kept in its order; one shows no price; the page's own is selected.
    expect(kibble?.sizes).toEqual([
      { label: '2 Pound (Pack of 1)', asin: 'B0EXKIBBL1', price: usd(1199), selected: false },
      { label: '5 Pound (Pack of 1)', asin: 'B0EXKIBBL2', price: usd(2499), selected: true },
      { label: '10 Pound (Pack of 1)', asin: 'B0EXKIBBL3', price: usd(4499), selected: false },
      { label: '15 Pound (Pack of 1)', asin: 'B0EXKIBBL4', price: usd(5999), selected: false },
      { label: '20 Pound (Pack of 1)', asin: 'B0EXKIBBL5', price: null, selected: false },
      { label: '25 Pound (Pack of 1)', asin: 'B0EXKIBBL6', price: usd(8999), selected: false },
    ])
    // The page shows the seventh: it takes the sixth place.
    const seventh = parseProduct(KIBBLE, 'USD', 'B0EXKIBBL7')?.sizes
    expect(seventh?.map((s) => [s.asin, s.selected]).slice(4)).toEqual([
      ['B0EXKIBBL5', false],
      ['B0EXKIBBL7', true],
    ])
    // With its own blocks gone, an "about" line and the carousel's coupon words aren't its own.
    const bare = KIBBLE.replace(/<!-- coupon -->[\s\S]*<!-- \/coupon -->/, '').replace(
      /<!-- subscribe -->[\s\S]*<!-- \/subscribe -->/,
      '',
    )
    expect(bare).toContain('Save 30% with coupon')
    expect(parseProduct(bare, 'USD')).toMatchObject({ coupon: null, subscribe: null })
  })

  it('reads a percent coupon, and every field again when the blocks are renamed', () => {
    const percent = parseProduct(
      KIBBLE.replace('Apply $2.00 coupon', 'Save 15% with coupon'),
      'USD',
    )
    expect(percent?.coupon).toEqual({ text: 'Save 15% with coupon', amountMinor: null, pct: 15 })
    // Every block's id renamed: the words in the product's own columns still give the same.
    const renamed = ['promoPriceBlockMessage_feature_div', 'couponBadgeRegularVpc', 'couponText']
      .concat(['snsAccordionRowMiddle', 'inline-twister-expander-content-size_name'])
      .reduce((page, id) => page.replaceAll(id, `renamed-${id.length}`), KIBBLE)
    const before = parseProduct(KIBBLE, 'USD')
    const after = parseProduct(renamed, 'USD')
    expect(before?.coupon?.amountMinor).toBe(200)
    expect(after).toMatchObject({
      coupon: before?.coupon,
      subscribe: { priceMinor: 2374, pct: 5 },
      sizes: before?.sizes,
    })
  })

  it('never passes on where a delivery goes, on a product page or in a delivery line', () => {
    // The page's "Deliver to" blocks (the header's, and one beside the delivery line) are invented.
    expect(PRODUCT).toContain('Deliver to Example - Springfield 00000')
    const page = parseProduct(PRODUCT, 'USD')
    expect(page?.delivery).toBe('FREE delivery Example day, Example month 7')
    expect(JSON.stringify(page)).not.toMatch(/Springfield|00000|Deliver to/)
    // The same words inside the delivery line itself are cut where they start; a postcode goes.
    const inLine = PRODUCT.replace(
      '<div id="contextualIngressPt" class="a-section">',
      '<div class="a-section">',
    )
    expect(parseProduct(inLine, 'USD')?.delivery).toBe('FREE delivery Example day, Example month 7')
    expect(deliveryOf('Delivery Example day. Ships to Springfield 00000. Details')).toBe(
      'Delivery Example day',
    )
    expect(deliveryOf('Springfield 00000')).toBeNull()
    // Shorter postcodes too: four digits, and three, a dash and four.
    expect(deliveryOf('FREE delivery Example day | Exampledam 1012 | Exampleshi 100-0001')).toBe(
      'FREE delivery Example day',
    )
  })

  it('stops at a sign-in or a robot check, and reads no page after it', async () => {
    for (const stop of ['sign-in.html', 'robot-check.html']) {
      const html = fixture(stop)
      const { out, fetched } = await read((url) => ({ url, html }), ['B0EXSTAND1', 'B0EXSTAND4'])
      expect(out).toEqual({ products: [], note: STOP_TEXT['sign-in'] })
      expect(fetched).toEqual(['https://www.amazon.com/dp/B0EXSTAND1'])
    }
  })
})
