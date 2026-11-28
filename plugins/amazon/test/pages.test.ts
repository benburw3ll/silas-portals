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
  readOrderDetails,
  readOrderStanding,
  shipmentStatus,
  statusWords,
} from '../server/pages.ts'
import { skeletonOf } from '../server/skeleton.ts'
import { fixture } from './fixtures.ts'

const PICTURE = (id: string) => `https://m.media-amazon.com/images/I/${id}._AC_SY90_.jpg`
/** Amazon Fresh's local-market id, as its links carry it (public: base64 of its name). */
const FRESH = 'QW1hem9uIEZyZXNo'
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
    // The grid: names from the pictures' alt text, the badge only above 1, an ingressAsin link,
    // and the local-market store a /dp/ link names (#1131).
    expect(list?.orders[1]?.items).toEqual([
      {
        asin: 'B0EXSOAP01',
        name: 'Example Dish Soap 500 ml',
        imageSrc: PICTURE('71exSoapA1'),
        quantity: 2,
        almBrand: FRESH,
      },
      {
        asin: 'B0EXTOWEL1',
        name: 'Example Paper Towels 6 Rolls',
        imageSrc: PICTURE('71exTowelA1'),
        quantity: null,
        almBrand: FRESH,
      },
      {
        asin: 'B0EXBREAD1',
        name: 'Example Sourdough Loaf',
        imageSrc: PICTURE('71exBreadA1'),
        quantity: null,
        almBrand: null,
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
    const reasons = (l: ReturnType<typeof parseOrderList>) => l?.unread.map((u) => u.reason)
    const fetched = parseOrderList(fixture('orders-fetched.html'), opts)
    expect(fetched).toMatchObject({ cards: 3, orders: [], unknown: 3 })
    expect(reasons(fetched)).toEqual(['no-id', 'no-id', 'no-id'])
    const unknown = parseOrderList(fixture('orders-unknown.html'), opts)
    expect(unknown).toMatchObject({ cards: 2, orders: [], unknown: 2 })
    expect(reasons(unknown)).toEqual(['no-id', 'no-id'])
    expect(parseOrderList(fixture('search.html'), opts)).toBeNull()
  })

  it('reads grocery cards: a weight badge, storefront links, and one it does not know (#1034)', () => {
    const html = fixture('orders-grocery.html')
    expect(pageKind(html)).toBe('orders')
    const list = parseOrderList(html, opts)
    expect(list?.orders.map((o) => [o.orderId, o.day, o.totalMinor, o.status])).toEqual([
      ['113-0000011-0000011', '2026-03-09', 1247, 'delivered'],
      ['113-0000012-0000012', '2026-03-08', 618, 'delivered'],
      ['113-0000013-0000013', '2026-03-07', 1866, 'delivered'],
      // Status words the reader doesn't know: read all the same, its status unknown.
      ['113-0000014-0000014', '2026-03-06', 420, 'unknown'],
    ])
    // A "0.5" badge is a thing sold by weight: one line, no count.
    expect(list?.orders[0]?.items.map((i) => [i.asin, i.quantity])).toEqual([
      ['B0EXAPPLE1', 2],
      ['B0EXBANAN1', null],
      ['B0EXMILK01', null],
    ])
    expect(list?.orders[0]?.items.map((i) => i.almBrand)).toEqual([FRESH, FRESH, FRESH])
    // An id out of its shape (too long, or other signs) is kept as none; an encoded sign is read.
    const brands = (id: string) =>
      parseOrderList(html.replaceAll(FRESH, id), opts)?.orders[0]?.items.map((i) => i.almBrand)
    expect(brands('Q'.repeat(41))).toEqual([null, null, null])
    expect(brands('QW1h%3Cb%3E')).toEqual([null, null, null])
    expect(brands('QW1h%2BZXNo')).toEqual(['QW1h+ZXNo', 'QW1h+ZXNo', 'QW1h+ZXNo'])
    // A storefront link with no ASIN leaves that product out, not the card; with none at all
    // the card is kept with no product, for its details page to name.
    expect(list?.orders[1]?.items.map((i) => i.asin)).toEqual(['B0EXGRAPE1'])
    expect(list?.orders[2]?.items).toEqual([])
    expect(list?.unread).toEqual([])
    // Its first line's words, masked for the log: a capital word after the first is `*`.
    expect(list?.newWords).toEqual([{ orderId: '113-0000014-0000014', words: 'example * *' }])
    // No name, no id: lower case, each digit a #, no sign, at most 40 characters.
    expect(statusWords('Ready 3:45 PM — Fresh-Example, Zone 7!')).toBe('ready # ## * * * * #')
    expect(statusWords('Signed by: J. DOE')).toBe('signed by * *')
    expect(statusWords('Delivered to (Jane), locker TBA123 and to:Jane')).toBe(
      'delivered to * locker * and to *',
    )
  })

  it('keeps the day a known shipment names when another is in new words (#1034)', () => {
    const shipment = (status: string, asin: string) => `
      <div class="delivery-box"><span class="delivery-box__primary-text">${status}</span>
        <div class="item-box"><a href="/dp/${asin}">Example thing</a></div>
      </div>`
    const html = `<div class="js-yo-main-content"><div class="order-card">
      <ul><li class="order-header__header-list-item">
        <span class="a-text-caps">Order placed</span><span class="a-size-base">March 9, 2026</span>
      </li><li class="order-header__header-list-item"><div class="yohtmlc-order-id">
        <span class="a-color-secondary a-text-caps">Order #</span>
        <span class="a-color-secondary">113-0000041-0000041</span>
      </div></li></ul>
      ${shipment('Arriving Friday', 'B0EXHIST01')}
      ${shipment('Handed to Jane at locker TBA123', 'B0EXHIST02')}
    </div></div>`
    const list = parseOrderList(html, { today: TODAY, currency: 'USD' })
    expect(
      list?.orders.map((o) => [o.status, o.expectedDay, o.deliveredDay, o.items.length]),
    ).toEqual([['unknown', '2026-03-13', null, 2]])
    expect(list?.newWords.map((n) => n.words)).toEqual(['handed to * at locker *'])
  })

  it('names the line that put an order on its way with no day, masked for the log', () => {
    // Invented words: a first line naming a service, a second saying only when it was ordered.
    const html = `<div class="js-yo-main-content"><div class="order-card">
      <ul><li class="order-header__header-list-item"><div class="yohtmlc-order-id">
        <span class="a-color-secondary a-text-caps">Order #</span>
        <span class="a-color-secondary">113-0000042-0000042</span>
      </div></li></ul>
      <div class="delivery-box"><span class="delivery-box__primary-text">Example Fresh</span>
        <span class="delivery-box__secondary-text">Ordered March 2</span>
        <div class="item-box"><a href="/dp/B0EXHIST03">Example thing</a></div>
      </div>
    </div></div>`
    const list = parseOrderList(html, { today: TODAY, currency: 'USD' })
    expect(list?.orders.map((o) => [o.status, o.expectedDay])).toEqual([['ordered', null]])
    expect(list?.noDay).toEqual([{ orderId: '113-0000042-0000042', words: 'ordered * #' }])
    // An order with a day to come, or one that came, has no such line.
    expect(
      parseOrderList(fixture('orders-drawn.html'), { today: TODAY, currency: 'USD' })?.noDay,
    ).toEqual([])
  })

  it('reads an order that came from a delivery note, and from "Ordered on" a week back (#1091)', () => {
    const list = parseOrderList(fixture('orders-old.html'), { today: TODAY, currency: 'USD' })
    expect(list?.orders.map((o) => [o.orderId, o.status, o.deliveredDay, o.items.length])).toEqual([
      ['113-0000022-0000022', 'delivered', null, 1],
      ['113-0000021-0000021', 'delivered', null, 2],
    ])
    expect([list?.newWords, list?.noDay, list?.unread]).toEqual([[], [], []])
    // Inside a week of the day it names, "Ordered on" is an order on its way, no day named.
    expect(shipmentStatus('Ordered on Friday, March 6, 2026', TODAY)).toEqual({
      status: 'ordered',
      day: null,
    })
    // A note that names who took a parcel is still words the reader doesn't know.
    expect(shipmentStatus('Handed to Jane at locker TBA123', TODAY)).toBeNull()
    // The details pages hold the same lines, in both layouts.
    const came = { status: 'delivered', expectedDay: null, deliveredDay: null }
    expect(readOrderStanding(fixture('order-details-left.html'), TODAY)).toEqual({
      orderId: '113-0000022-0000022',
      standing: came,
    })
    expect(readOrderStanding(fixture('order-details-ufpo-ordered.html'), TODAY)).toEqual({
      orderId: '113-0000021-0000021',
      standing: came,
    })
    expect(readOrderStanding(fixture('order-details-1.html'), TODAY)?.standing).toEqual({
      status: 'shipped',
      expectedDay: '2026-03-11',
      deliveredDay: null,
    })
    // Words the reader doesn't know settle nothing; a page of another kind is no order's.
    const odd = fixture('order-details-left.html').replace('Your package was left', 'Signed for')
    expect(readOrderStanding(odd, TODAY)).toEqual({
      orderId: '113-0000022-0000022',
      standing: null,
    })
    expect(readOrderStanding(fixture('search.html'), TODAY)).toBeNull()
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
          almBrand: null,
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
    // A product link naming a local-market store gives it (#1131).
    const fresh = html.replaceAll(
      '/dp/B0EXOAT001?ref=example',
      `/dp/B0EXOAT001?almBrandId=${FRESH}`,
    )
    expect(parseOrderDetails(fresh, 'USD')?.items[0]?.almBrand).toBe(FRESH)
  })

  it('reads the second layout: by weight, a substitution, and leaves out what did not come', () => {
    const html = fixture('order-details-ufpo.html')
    expect(pageKind(html)).toBe('order-details')
    const read = parseOrderDetails(html, 'USD')
    expect([read?.orderId, read?.day, read?.totalMinor]).toEqual([
      '113-0000013-0000013',
      '2026-03-07',
      1866,
    ])
    // The prices add up to the subtotal as lines: $7.98 for two is $3.99 each. The weighed
    // thing is one at the price paid; the substitution is the thing that came; the cheese that
    // did not come, and the "buy it again" widget, are not there.
    expect(read?.items.map((i) => [i.asin, i.name, i.quantity, i.unitPriceMinor])).toEqual([
      ['B0EXAPPLE1', 'Example Apples, 6 Pack', 2, 399],
      ['B0EXBANAN1', 'Example Bananas, by weight', 1, 359],
      ['B0EXSPIN02', 'Example Baby Spinach 250 g', 1, 349],
    ])
    expect(read?.items[0]?.imageSrc).toBe(PICTURE('71exApple01'))
    // A row's link that names a local-market store gives it (#1131); these name none.
    expect(read?.items.map((i) => i.almBrand)).toEqual([null, null, null])
    const fresh = html.replace('/dp/B0EXAPPLE1?ref=example', `/dp/B0EXAPPLE1?almBrandId=${FRESH}`)
    expect(parseOrderDetails(fresh, 'USD')?.items[0]?.almBrand).toBe(FRESH)
    // A row with no product id is the whole page's to leave out: never a half-read order.
    expect(
      readOrderDetails(html.replace('/dp/B0EXSPIN02?ref=example', '/example/storefront'), 'USD'),
    ).toEqual({ reason: 'item-asin' })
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
      // An id keeps its words (#1340), never its digits: the shipment's own part is masked.
      'example1',
    ]) {
      expect(skeleton).not.toContain(value)
    }
    expect(skeleton).toContain('#shipToInsertionNode-shippingAddress-#')
    // A mixed-case class name is a token, masked like one with a digit.
    expect(skeletonOf('<div class="a-row exampleToken"></div>')).toContain(':div.a-row.#')
  })

  it('keeps ids, form paths and control names and types, and no id, value, text or query of anyone (#1340)', () => {
    const page = [
      '<div id="order-113-0000042-0000042" class="order-card">',
      '<form id="addToCart" action="/cart/add-to-cart/local-market/QW1hem9uIEZyZXNo/ref=dp_atc?asin=B0EXAMPLE7&session=ab12cd34ef">',
      '<input type="hidden" name="ASIN" value="B0EXAMPLE7">',
      '<input id="add-to-cart-button" type="submit" name="submit.add-to-cart" value="Add to Cart" title="12 Example Lane" aria-label="Sam Example">',
      '<span class="a-button-text">12 Example Lane, Sampletown EX 00000</span>',
      '<a href="https://www.amazon.com/cart/smart-wagon?newItems=B0EXAMPLE7" role="button">Cart</a>',
      '<a href="/dp/B0EXAMPLE7?ref=x">Example Oat Drink</a>',
      '<img alt="Example Oat Drink" src="https://m.media-amazon.com/images/I/x.jpg">',
      '</form></div>',
    ].join('')
    const skeleton = skeletonOf(page)
    expect(skeleton.split('\n')).toEqual([
      '1:html',
      '2:head',
      '2:body',
      '3:div.order-card#order-113-#-#',
      '4:form#addToCart[action=/cart/add-to-cart/local-market/#/ref=dp_atc]',
      '5:input[name=ASIN][type=hidden]',
      '5:input#add-to-cart-button[name=submit.add-to-cart][type=submit]',
      '5:span.a-button-text',
      '5:a[role=button][href=/cart/smart-wagon]',
      '5:a',
      '5:img',
      '',
    ])
    for (const value of [
      '0000042',
      'B0EXAMPLE7',
      'QW1hem9uIEZyZXNo',
      'ab12cd34ef',
      'session',
      'Example',
      'Lane',
      'Sampletown',
      '00000',
      'Add to Cart',
      '/dp/',
      'newItems',
      'media-amazon',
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
    // A struck list price and a deal badge (#1040); a price per unit is no regular price.
    expect(results.map((r) => [r.asin, r.listMinor, r.deal])).toEqual([
      ['B0EXSPON01', null, null],
      ['B0EXSTAND1', 1999, 'Limited time deal'],
      ['B0EXSTAND2', null, null],
      ['B0EXSTAND3', null, null],
      ['B0EXSTAND4', null, null],
    ])
    expect(results[1]?.delivery).toBe('Delivery Example day')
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
