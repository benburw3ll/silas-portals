// The page reader against hand-written fixtures in Amazon's pages' shapes (invented products,
// no real page saved), and the links and prices it builds on.
import { describe, expect, it } from 'vitest'
import { orderUrl, pictureUrl, searchUrl } from '../server/cart.ts'
import { pageKind, parseBuyAgain, parsePrice, parseSearch } from '../server/pages.ts'
import { fixture } from './fixtures.ts'

describe('pageKind', () => {
  it('tells a sign-in page, a robot check and a changed page apart', () => {
    expect(pageKind(fixture('sign-in.html'))).toBe('sign-in')
    expect(pageKind(fixture('robot-check.html'))).toBe('robot-check')
    expect(pageKind(fixture('changed.html'))).toBe('other')
    // A sign-in Amazon redirected to is one by its address alone.
    expect(pageKind('<html><body></body></html>', 'https://www.amazon.com/ap/signin?x=1')).toBe(
      'sign-in',
    )
  })
})

describe('the links and prices', () => {
  it('reads prices in the store currency and builds links only on allowed hosts', () => {
    expect(parsePrice('$12.99', 'USD')).toBe(1299)
    expect(parsePrice('12,99 €', 'EUR')).toBe(1299)
    expect(parsePrice('£1,299.00', 'GBP')).toBe(129900)
    expect(parsePrice('¥1,280', 'JPY')).toBe(1280)
    expect(parsePrice('Currently unavailable', 'USD')).toBeNull()
    expect(orderUrl('www.amazon.de', '302-0000001-0000001')).toBe(
      'https://www.amazon.de/gp/your-account/order-details?orderID=302-0000001-0000001',
    )
    expect(orderUrl('evil.example', '111-0000001-0000001')).toMatch(/^https:\/\/www\.amazon\.com\//)
    expect(orderUrl('www.amazon.com', '../../x')).toBeNull()
    expect(searchUrl('www.amazon.com', 'phone stand')).toBe(
      'https://www.amazon.com/s?k=phone+stand',
    )
    expect(pictureUrl('https://m.media-amazon.com/images/I/71exampleAB._AC_UL320_.jpg')).toBe(
      'https://m.media-amazon.com/images/I/71exampleAB._SL96_.jpg',
    )
    expect(pictureUrl('https://evil.example/images/I/71exampleAB.jpg')).toBeNull()
    expect(pictureUrl('http://m.media-amazon.com/images/I/71exampleAB.jpg')).toBeNull()
  })
})

describe('parseSearch', () => {
  it('reads each result once, tells sponsored ones, and skips the list price', () => {
    const html = fixture('search.html')
    expect(pageKind(html)).toBe('search')
    const results = parseSearch(html, 'USD') ?? []
    expect(results.map((r) => [r.asin, r.priceMinor, r.sponsored])).toEqual([
      ['B0EXSPON01', 999, true],
      ['B0EXSTAND1', 1299, false],
      ['B0EXSTAND2', 3450, false],
      ['B0EXSTAND3', null, false],
      ['B0EXSTAND4', 849, false],
    ])
    expect(results[1]).toMatchObject({
      name: 'Example Aluminium Phone Stand, Adjustable',
      rating: 4.6,
      ratings: 1234,
      imageSrc: 'https://m.media-amazon.com/images/I/71exStand01._AC_UL320_.jpg',
    })
    expect(results[2]?.ratings).toBe(2300)
    expect(parseSearch(fixture('changed.html'), 'USD')).toBeNull()
  })
})

describe('parseBuyAgain next page', () => {
  it('takes only a path on the same store, never another host', () => {
    const page = (href: string) =>
      parseBuyAgain(
        fixture('buy-again.html').replace(
          '</body>',
          `<ul class="a-pagination"><li class="a-last"><a href="${href}">Next</a></li></ul></body>`,
        ),
        'USD',
      )?.next
    expect(page('/gp/buyagain?page=2')).toBe('/gp/buyagain?page=2')
    expect(page('//evil.example/x')).toBeNull()
    expect(page('https://evil.example/x')).toBeNull()
    // A URL parser reads "/\host" as "//host": refused as well.
    expect(new URL(page('/\\evil.example/x') ?? '/', 'https://www.amazon.com').host).toBe(
      'www.amazon.com',
    )
  })
})
