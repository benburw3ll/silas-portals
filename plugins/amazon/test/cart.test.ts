import { describe, expect, it } from 'vitest'
import { amazonHost, cartUrl, localCartUrl, localProductUrl, productUrl } from '../server/cart.ts'
import { localMarketName } from '../stores.ts'

describe('amazonHost', () => {
  it('picks the store most orders came from, and ignores what is not a store', () => {
    expect(
      amazonHost(['Amazon.co.uk', 'Amazon.com', 'panda01', 'Amazon.co.uk', null, 'panda01']),
    ).toBe('www.amazon.co.uk')
    expect(amazonHost(['panda01', null])).toBe('www.amazon.com')
    expect(amazonHost([])).toBe('www.amazon.com')
  })
})

describe('cartUrl', () => {
  it('builds the add-to-cart link, quantities from 1 to 99', () => {
    expect(
      cartUrl('www.amazon.co.uk', [
        { asin: 'B000000001', quantity: 5 },
        { asin: 'B000000002', quantity: 0 },
        { asin: 'B000000003', quantity: 500 },
      ]),
    ).toBe(
      'https://www.amazon.co.uk/gp/aws/cart/add.html?ASIN.1=B000000001&Quantity.1=5' +
        '&ASIN.2=B000000002&Quantity.2=1&ASIN.3=B000000003&Quantity.3=99',
    )
    expect(cartUrl('www.amazon.com', [])).toBeNull()
  })

  it('keeps every link on an Amazon store, and stops at 50 items', () => {
    expect(cartUrl('shop.example', [{ asin: 'B000000001', quantity: 1 }])).toMatch(
      /^https:\/\/www\.amazon\.com\//,
    )
    expect(productUrl('shop.example', 'B000000001')).toBe('https://www.amazon.com/dp/B000000001')
    expect(productUrl('www.amazon.de', 'B000000001')).toBe('https://www.amazon.de/dp/B000000001')
    const many = Array.from({ length: 60 }, (_, i) => ({
      asin: `B${String(i).padStart(9, '0')}`,
      quantity: 1,
    }))
    const url = cartUrl('www.amazon.com', many) ?? ''
    expect(url).toContain('ASIN.50=')
    expect(url).not.toContain('ASIN.51=')
  })
})

describe('a local-market store (#1131)', () => {
  const FRESH = 'QW1hem9uIEZyZXNo'

  it('links its own cart and its product pages on an allowed host, the id encoded', () => {
    expect(localCartUrl('www.amazon.com', FRESH)).toBe(
      `https://www.amazon.com/cart/localmarket?almBrandId=${FRESH}`,
    )
    expect(localProductUrl('www.amazon.com', 'B000000001', FRESH)).toBe(
      `https://www.amazon.com/dp/B000000001?almBrandId=${FRESH}&fpw=alm`,
    )
    // A host from anywhere else is never used; the id can't add to the query.
    expect(localCartUrl('shop.example', 'ab+c/=&x=1')).toBe(
      'https://www.amazon.com/cart/localmarket?almBrandId=ab%2Bc%2F%3D%26x%3D1',
    )
    expect(localProductUrl('evil.example', 'B000000001', FRESH)).toMatch(
      /^https:\/\/www\.amazon\.com\/dp\//,
    )
  })

  it('names the ids it knows, and any other "your grocery store"', () => {
    expect(localMarketName('www.amazon.com', FRESH)).toBe('Amazon Fresh')
    expect(localMarketName('www.amazon.com', 'VUZHIFdob2xlIEZvb2Rz')).toBe('Whole Foods')
    expect(localMarketName('www.amazon.com', 'RXhhbXBsZQ==')).toBe('your grocery store')
    expect(localMarketName('www.amazon.co.uk', FRESH)).toBe('your grocery store')
  })
})
