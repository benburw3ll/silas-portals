// The page reader against hand-written fixtures in Amazon's pages' shapes (invented products,
// no real page saved), and the links and prices it builds on.
import { describe, expect, it } from 'vitest'
import { orderUrl, pictureUrl, searchUrl } from '../server/cart.ts'
import { pageKind, parsePrice } from '../server/pages.ts'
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
