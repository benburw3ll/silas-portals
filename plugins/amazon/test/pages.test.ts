// The page reader against hand-written fixtures in Amazon's pages' shapes (invented products,
// no real page saved), and the links and prices it builds on.
import { describe, expect, it } from 'vitest'
import { orderDetailsUrl, orderUrl, pictureUrl, searchUrl } from '../server/cart.ts'
import {
  pageKind,
  parseBuyAgain,
  parseOrderDetails,
  parseOrderList,
  parsePrice,
  parseSearch,
  shipmentStatus,
} from '../server/pages.ts'
import { skeletonOf } from '../server/skeleton.ts'
import { fixture } from './fixtures.ts'

const PICTURE = (id: string) => `https://m.media-amazon.com/images/I/${id}._AC_SY90_.jpg`
/** A Tuesday. */
const TODAY = '2026-03-10'

describe('parseOrderList', () => {
  const opts = { today: TODAY, currency: 'USD' }

  it('reads each layout of a drawn list, two shipments too, and counts the card it does not know', () => {
    const html = fixture('orders-drawn.html')
    expect(pageKind(html)).toBe('orders')
    const list = parseOrderList(html, opts)
    expect([list?.cards, list?.unknown]).toEqual([5, 1])
    expect(
      list?.orders.map((o) => [
        o.orderId,
        o.day,
        o.totalMinor,
        o.status,
        o.expectedDay,
        o.deliveredDay,
      ]),
    ).toEqual([
      ['113-0000001-0000001', '2026-03-09', 498, 'shipped', '2026-03-11', null],
      ['113-0000002-0000002', '2026-03-07', 2147, 'delivered', null, '2026-03-08'],
      // One shipment came, the other is on its way: the order is too, due Thursday.
      ['113-0000003-0000003', '2026-03-04', 3598, 'shipped', '2026-03-12', null],
      ['113-0000004-0000004', '2026-02-27', 1598, 'delivered', null, '2026-03-02'],
    ])
    // The grid: names from the pictures' alt text, the badge only above 1, an ingressAsin link.
    expect(list?.orders[1]?.items).toEqual([
      {
        asin: 'B0EXSOAP01',
        name: 'Example Dish Soap 500 ml',
        imageSrc: PICTURE('71exSoapA1'),
        quantity: 2,
      },
      {
        asin: 'B0EXTOWEL1',
        name: 'Example Paper Towels 6 Rolls',
        imageSrc: PICTURE('71exTowelA1'),
        quantity: null,
      },
      {
        asin: 'B0EXBREAD1',
        name: 'Example Sourdough Loaf',
        imageSrc: PICTURE('71exBreadA1'),
        quantity: null,
      },
    ])
    expect(list?.orders[2]?.items.map((i) => i.asin)).toEqual(['B0EXSTAND1', 'B0EXCABLE1'])
    expect(list?.orders[3]?.items.map((i) => [i.asin, i.name])).toEqual([
      ['B0EXMUG001', 'Example Ceramic Mug'],
      ['B0EXTEA001', 'Example Green Tea 20 Bags'],
    ])
  })

  it('reads no order from a fetched list, nor from cards in a shape it does not know', () => {
    expect(pageKind(fixture('orders-fetched.html'))).toBe('orders')
    expect(parseOrderList(fixture('orders-fetched.html'), opts)).toEqual({
      cards: 3,
      orders: [],
      unknown: 3,
    })
    expect(parseOrderList(fixture('orders-unknown.html'), opts)).toEqual({
      cards: 2,
      orders: [],
      unknown: 2,
    })
    expect(parseOrderList(fixture('search.html'), opts)).toBeNull()
  })

  it("reads Amazon's words for where a shipment stands, and the day they name", () => {
    expect(shipmentStatus('Arriving Thursday', TODAY)).toEqual({
      status: 'shipped',
      day: '2026-03-12',
    })
    expect(shipmentStatus('Delivered yesterday', TODAY)).toEqual({
      status: 'delivered',
      day: '2026-03-09',
    })
    // No year: the one nearest today.
    expect(shipmentStatus('Delivered Dec 30', '2027-01-02')?.day).toBe('2026-12-30')
    expect(shipmentStatus('Out for delivery', TODAY)).toEqual({
      status: 'out-for-delivery',
      day: TODAY,
    })
    expect(shipmentStatus('Not yet shipped', TODAY)?.status).toBe('ordered')
    expect(shipmentStatus('Return complete', TODAY)?.status).toBe('returned')
    // A delivery service's name says nothing of where it stands.
    expect(shipmentStatus('Same-Day Delivery', TODAY)).toBeNull()
  })
})

describe('parseOrderDetails', () => {
  it("reads each product's quantity and price of one, and the grand total", () => {
    const html = fixture('order-details-1.html')
    expect(pageKind(html)).toBe('order-details')
    expect(parseOrderDetails(html, 'USD')).toEqual({
      orderId: '113-0000001-0000001',
      day: '2026-03-09',
      totalMinor: 498,
      items: [
        {
          asin: 'B0EXOAT001',
          name: 'Example Oat Drink 1 L',
          quantity: 2,
          unitPriceMinor: 249,
          imageSrc: PICTURE('71exOatA01'),
        },
      ],
    })
    // Two shipments; an empty quantity is one.
    expect(
      parseOrderDetails(fixture('order-details-3.html'), 'USD')?.items.map((i) => [
        i.asin,
        i.quantity,
        i.unitPriceMinor,
      ]),
    ).toEqual([
      ['B0EXSTAND1', 1, 1299],
      ['B0EXCABLE1', 1, 2299],
    ])
    expect(parseOrderDetails(fixture('orders-drawn.html'), 'USD')).toBeNull()
  })

  it('builds a details address only from an id of the known shape, on an allowed store', () => {
    expect(orderDetailsUrl('www.amazon.co.uk', '113-0000001-0000001')).toBe(
      'https://www.amazon.co.uk/your-orders/order-details?orderID=113-0000001-0000001',
    )
    expect(orderDetailsUrl('evil.example', '113-0000001-0000001')).toMatch(
      /^https:\/\/www\.amazon\.com\//,
    )
    for (const id of ['113-0000001-0000001&x=1', '../../x', '113-000001-0000001', '']) {
      expect(orderDetailsUrl('www.amazon.com', id)).toBeNull()
    }
  })
})

describe('skeletonOf', () => {
  it("keeps the tags and class names and nothing of the page's text, links or values", () => {
    const skeleton = skeletonOf(fixture('orders-drawn.html'))
    expect(skeleton).toContain(':div.order-card.js-order-card')
    expect(skeleton).toContain(':span.a-size-medium.delivery-box__primary-text.a-text-bold')
    for (const value of [
      '113-0000001',
      'Example',
      'Zorbulon',
      'EXAMPLETRACK',
      '/dp/',
      'B0EX',
      '$4.98',
      'March',
      'Arriving',
      'media-amazon',
      'shipToInsertionNode',
    ]) {
      expect(skeleton).not.toContain(value)
    }
  })
})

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
