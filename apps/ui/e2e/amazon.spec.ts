// Amazon's body fits the console (#1270, ADR-0069 decision 6): with long made-up product names
// and a 40-character word with no space, in the cart, the wishes' candidates, what is arriving, an
// opened order, the orders list, Buy again and its prices, every tab of the body in the pane is no
// wider than the pane, at its declared compact width too, and grown it sets Shop beside Orders
// across the pane. The shell hears the body's narrowest width (its min-content), so that is what is
// measured. Amazon's answers are routed in here: synthetic data only, and nothing reaches the dev
// core's Amazon.
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

const AT = new Date(Date.now() - 3_600_000).toISOString()
const dayAfter = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
const usd = (minor: number) => ({ minor, currency: 'USD' })
/** 111 characters, with spaces. */
const LONG =
  'Zorbulon ultra-concentrated lavender and cedarwood laundry detergent pods, family size refill pouch, 150 count'
/** 72 characters, with spaces. */
const MID = 'Quillet stainless steel insulated travel mug with leakproof lid, 20 ounce'
/** 40 characters with no space: a model code, or a word no line can break. */
const BARE = 'ZORBULONFAMILYSIZEREFILLSAVINGSCODE20261'
const FRESH = { brand: 'U3ludGhldGlj', name: 'Synthetic Neighbourhood Grocery Market Express' }
const dp = (asin: string) => `https://www.amazon.com/dp/${asin}`

const product = (asin: string, name: string) => ({
  asin,
  name,
  times: 6,
  units: 9,
  lastAt: AT,
  lastPrice: usd(1299),
  url: dp(asin),
  image: null,
  priceNow: { minor: 1549, currency: 'USD', seenAt: AT },
  lowest: usd(1199),
  store: null,
})
const top = [product('B0ZORB0001', LONG), product('B0ZORB0002', BARE), product('B0ZORB0003', MID)]
const line = (p: (typeof top)[number], over: Record<string, unknown> = {}) => ({
  ...p,
  quantity: 2,
  query: null,
  price: p.lastPrice,
  state: 'proposed',
  why: 'usual',
  from: null,
  ...over,
})
const [first, second, third] = top as [(typeof top)[0], (typeof top)[0], (typeof top)[0]]
const basket = {
  lines: [
    line(first, { store: FRESH, state: 'sent' }),
    line(second, { why: 'picked', from: 5, state: 'added' }),
    line(third),
  ],
  units: 6,
  cartUrl: `https://www.amazon.com/gp/aws/cart/add.html?ASIN.1=${first.asin}&Quantity.1=2`,
  localLinks: [
    {
      store: FRESH,
      cartUrl: 'https://www.amazon.com/cart/localmarket',
      products: [
        { asin: first.asin, name: LONG, quantity: 2, url: dp(first.asin) },
        { asin: second.asin, name: BARE, quantity: 1, url: dp(second.asin) },
      ],
    },
  ],
  estimate: usd(5196),
  sentAt: AT,
}

const candidate = (asin: string, name: string) => ({
  asin,
  name,
  price: usd(1899),
  listPrice: usd(2499),
  deal: 'Limited time deal',
  rating: 4.6,
  ratings: 12873,
  delivery: 'FREE delivery Tomorrow by 10pm',
  image: null,
  url: dp(asin),
})
const wish = (id: number, words: string, state: string, over: Record<string, unknown> = {}) => ({
  id,
  words,
  quantity: 2,
  maxPrice: usd(2000),
  note: null,
  state,
  waiting: null,
  candidates: [],
  askedAt: AT,
  ...over,
})
const wishes = [
  wish(1, LONG, 'pick', {
    candidates: [
      candidate('B0CAND0001', LONG),
      candidate('B0CAND0002', BARE),
      candidate('B0CAND0003', MID),
    ],
  }),
  wish(2, BARE, 'looking', { waiting: `Waits for the browser to open the search for ${BARE}` }),
  wish(3, MID, 'none'),
]

const item = (asin: string, name: string) => ({
  asin,
  name,
  quantity: 2,
  unitPrice: usd(1299),
  image: null,
  url: dp(asin),
})
const order = (id: string, status: string, expectedDay: string | null, names: string[]) => ({
  orderId: id,
  orderedAt: AT,
  day: dayAfter(0),
  total: usd(5196),
  status,
  expectedDay,
  deliveredDay: null,
  url: `https://www.amazon.com/gp/your-account/order-details?orderID=${id}`,
  items: names.map((n, i) => item(`B0ORDR000${String(i)}`, n)),
})
const arriving = [
  order('111-0000001-0000001', 'out-for-delivery', dayAfter(0), [LONG, BARE, MID, LONG]),
  order('111-0000002-0000002', 'shipped', dayAfter(1), [BARE]),
  order('111-0000003-0000003', 'shipped', dayAfter(-3), [MID]),
]
const unread = {
  orderId: '111-0000004-0000004',
  orderedAt: AT,
  day: dayAfter(-9),
  total: null,
  status: 'unknown',
  expectedDay: null,
  deliveredDay: null,
  url: 'https://www.amazon.com/gp/your-account/order-details?orderID=111-0000004-0000004',
  items: [],
  read: false,
}

const answers: Record<string, unknown> = {
  'amazon.overview': {
    orders: 40,
    lines: 120,
    firstAt: AT,
    lastAt: AT,
    importedAt: AT,
    top,
    basket,
    arriving: 3,
    arrivingToday: 1,
    source: {
      linked: true,
      away: false,
      allowed: true,
      drawn: true,
      acting: false,
      extensionOld: false,
      paused: false,
      readAt: AT,
      ordersAt: AT,
      attention: null,
      history: { years: 3, backTo: AT, reading: true },
    },
    store: 'www.amazon.com',
  },
  'amazon.wishes': { wishes },
  'amazon.arriving': { orders: arriving },
  'amazon.orderList': { orders: [...arriving, unread], more: true },
  'amazon.prices': {
    today: dayAfter(0),
    moves: [
      {
        asin: first.asin,
        name: LONG,
        paid: usd(1299),
        paidDay: dayAfter(-30),
        now: usd(1549),
        nowDay: dayAfter(0),
        pct: 19,
        direction: 'up',
        times: 6,
        url: dp(first.asin),
        image: null,
      },
      {
        asin: second.asin,
        name: BARE,
        paid: usd(1299),
        paidDay: dayAfter(-40),
        now: usd(1099),
        nowDay: dayAfter(-2),
        pct: -15,
        direction: 'down',
        times: 3,
        url: dp(second.asin),
        image: null,
      },
    ],
  },
  'amazon.cart': {
    carts: [
      {
        store: null,
        state: 'items',
        lines: [],
        subtotal: usd(2598),
        link: 'https://www.amazon.com/gp/cart/view.html',
      },
      {
        store: FRESH,
        state: 'unknown',
        lines: [],
        subtotal: null,
        link: 'https://www.amazon.com/cart/localmarket',
      },
    ],
    readAt: AT,
    note: null,
  },
  'amazon.checkoutUsualView': {
    card: '1234',
    address: 'Synthetic home on Zorbulon Lane, flat 12',
    ceilings: { order: 150, day: 300, currency: 'USD', own: false },
  },
}

/** Amazon's manifest: `sizes.compact.width` and `sizes.wide` (plugins/amazon/manifest.ts). */
const COMPACT = 380
const WIDE = { width: 732, height: 800 }
/** The console's pane, as the shell places it inside the panel's 1 px border. */
const PANE = { width: 655, height: 588 }

interface Fit {
  /** How far the page scrolls sideways. */
  page: number
  /** How far the body's box scrolls sideways. */
  sideways: number
  /** The body's narrowest width: its min-content, as the shell hears it. */
  narrowest: number
}

/** In the page: how the body in `place` fits its window. */
function fitOf(place: Element): Fit | null {
  const box = place.firstElementChild
  const body = box?.firstElementChild
  if (!(box instanceof HTMLElement) || !(body instanceof HTMLElement)) return null
  const was = body.style.cssText
  body.style.width = 'min-content'
  body.style.minWidth = '0'
  const narrowest = body.getBoundingClientRect().width
  body.style.cssText = was
  return {
    page: document.documentElement.scrollWidth - window.innerWidth,
    sideways: box.scrollWidth - box.clientWidth,
    narrowest: Math.round(narrowest),
  }
}

/** Opens Amazon's body in `place`, with its answers routed in and its first order opened. */
async function open(page: Page, place: 'pane' | 'grown') {
  await page.route('**/v1/actions/amazon.*', async (route) => {
    const output = answers[new URL(route.request().url()).pathname.split('/').pop() ?? '']
    await (output === undefined ? route.continue() : route.fulfill({ json: { output } }))
  })
  await page.goto('about:blank')
  await page.goto(`/widget.html#/amazon?view=focus&place=${place}`)
  await expect(page.getByRole('tablist', { name: 'Amazon' })).toBeVisible()
  return page.locator(`[data-place="${place}"]`)
}

/** Every tab in turn: each one's fit, with the order opened and the carts read. */
async function everyTab(page: Page, place: 'pane' | 'grown') {
  const where = await open(page, place)
  const fits: Record<string, Fit | null> = {}
  for (const tab of await page.getByRole('tab').all()) {
    await tab.click()
    const panel = page.locator('[role="tabpanel"]:not([hidden])')
    if ((await panel.getByRole('list', { name: 'Arriving' }).count()) > 0) {
      await panel.getByRole('list', { name: 'Arriving' }).getByRole('button').first().click()
      await expect(panel.getByRole('list', { name: /^Order 111-/ })).toBeVisible()
      await expect(panel.getByRole('button', { name: /^Order of .*not read/ })).toBeVisible()
    }
    if ((await panel.getByTestId('amazon-carts').count()) > 0) {
      await panel.getByRole('button', { name: 'Look' }).click()
      await expect(panel.getByRole('button', { name: /^Open your .* cart on Amazon/ })).toHaveCount(
        2,
      )
    }
    if ((await panel.getByRole('list', { name: 'Bought most' }).count()) > 0) {
      await expect(panel.getByRole('list', { name: 'Prices' })).toBeVisible()
    }
    if ((await panel.getByTestId('amazon-connection').count()) > 0) {
      await expect(panel.getByTestId('amazon-usual')).toBeVisible()
    }
    fits[(await tab.getAttribute('aria-label')) ?? ''] = await where.evaluate(fitOf)
  }
  return fits
}

for (const width of [PANE.width, COMPACT]) {
  test(`Amazon's body with long names fits the pane at ${String(width)} px, every tab`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: PANE.height })
    const fits = await everyTab(page, 'pane')
    console.log(`Amazon in the pane at ${String(width)} px: ${JSON.stringify(fits)}`)
    expect(Object.keys(fits)).toHaveLength(4)
    for (const [tab, fit] of Object.entries(fits)) {
      expect(fit?.page, tab).toBeLessThanOrEqual(0)
      expect(fit?.sideways, tab).toBeLessThanOrEqual(0)
      // Its narrowest is inside the compact width it declares, so it never scrolls sideways.
      expect(fit?.narrowest, tab).toBeLessThanOrEqual(COMPACT)
    }
  })
}

test("Amazon's body grown sets Shop beside Orders across the pane", async ({ page }) => {
  await page.setViewportSize(WIDE)
  const fits = await everyTab(page, 'grown')
  console.log(`Amazon grown at ${String(WIDE.width)} px: ${JSON.stringify(fits)}`)
  for (const [tab, fit] of Object.entries(fits)) {
    expect(fit?.page, tab).toBeLessThanOrEqual(0)
    expect(fit?.sideways, tab).toBeLessThanOrEqual(0)
  }
  await page.getByRole('tab').first().click()
  const span = await page.locator('[data-place="grown"]').evaluate((el) => {
    const box = el.firstElementChild
    const columns = el.querySelector('[data-testid="amazon-columns"]')
    if (!(box instanceof HTMLElement) || columns === null) return null
    return {
      columns: getComputedStyle(columns).gridTemplateColumns.split(' ').length,
      empty: box.clientWidth - columns.getBoundingClientRect().width,
    }
  })
  expect(span?.columns).toBe(2)
  // The two columns span the pane less its padding: no more than a third of it stays empty.
  expect(span?.empty).toBeLessThanOrEqual(WIDE.width / 3)
})
