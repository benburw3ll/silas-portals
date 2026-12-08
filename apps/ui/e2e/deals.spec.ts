// Deals's body fits the console (#1270, ADR-0069 decision 6): with long made-up product names,
// a pasted link and a coupon code, the body in the pane is no wider than the pane, at its declared
// compact width too, and grown it sets its cards side by side across the pane. The shell hears the
// body's narrowest width (its min-content), so that is what is measured. Deals's answers are
// routed in here: synthetic data only, and nothing reaches the dev core's Deals.
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

const AT = new Date(Date.now() - 3_600_000).toISOString()
const usd = (minor: number) => ({ minor, currency: 'USD' })
const LONG =
  'Zorbulon ultra-concentrated lavender and cedarwood laundry detergent pods, family size refill pouch, 150 count'
const BARE = 'ZORBULONFAMILYSIZEREFILLSAVINGSCODE20261'
const STORE = 'Synthetic Wholesale Warehouse Club Online Marketplace Outlet'

const offer = (id: string) => ({
  id,
  huntId: 'h1',
  kind: 'bulk',
  title: LONG,
  store: STORE,
  url: 'https://shop.example/p/zorbulon-pods',
  price: usd(2899),
  shipping: null,
  coupon: BARE,
  size: '150 count family size refill pouch',
  landed: usd(2499),
  unitPrice: null,
  savings: usd(800),
  savingsPct: 24,
  quality: 'equal',
  why: `Same pods in a bigger pouch; check ${BARE} still applies at checkout.`,
  confidence: 80,
  seenAt: AT,
  landedKnown: false,
  shortOfFree: null,
  after: null,
  repeat: null,
  discounts: [],
  yearly: null,
  checkedAt: null,
  signedIn: false,
  condition: 'refurbished',
})

const hunt = (id: string, query: string, status: string) => ({
  id,
  query,
  itemId: null,
  depth: 'deep',
  generics: true,
  status,
  askedVia: 'widget',
  baseline: { price: usd(3299), store: null, size: '150 count' },
  summary: status === 'done' ? `Found it for less at ${STORE}: ${LONG}.` : null,
  offers: status === 'done' ? [offer('o1'), offer('o2')] : [],
  best: status === 'done' ? offer('o1') : null,
  searches: 14,
  costUsd: 0.04,
  error: status === 'failed' ? `No price for ${BARE}` : null,
  createdAt: AT,
  finishedAt: AT,
  answer: [],
  timing: null,
  cart: null,
  act: null,
  checks: { coupons: true, pages: 0, leftOut: 0, amazon: 'none' },
  beatenBy: null,
})

const item = (id: string, name: string) => ({
  id,
  name,
  brand: null,
  size: '150 count family size refill pouch',
  store: STORE,
  url: null,
  lastPrice: usd(3299),
  bought: 4,
  lastBoughtAt: AT,
  everyDays: 30,
  nextAt: AT,
  watch: true,
  source: 'receipt',
  lastHuntAt: AT,
  best: offer('o1'),
  amazonNow: { price: usd(3499), seenAt: AT, pct: 6 },
})

const recent = [
  hunt('h1', LONG, 'done'),
  hunt('h2', `https://shop.example/${BARE}/${BARE.toLowerCase()}`, 'waiting'),
  hunt('h3', BARE, 'failed'),
]

const answers: Record<string, unknown> = {
  'deals.overview': {
    items: 2,
    watching: 2,
    queued: 1,
    recent,
    budget: { todayUsd: 0.04, leftUsd: 0.46, quickHuntsLeft: 9, quickUsd: 0.05, deepUsd: 0.23 },
  },
  'deals.items': { items: [item('i1', LONG), item('i2', BARE)] },
  'deals.results': { hunt: recent[0] },
  'deals.shopping': {
    shopping: {
      stores: [],
      memberships: [],
      pickup: false,
      area: null,
      wishes: [],
      cashback: [],
      cards: [],
      saleWeeks: [],
    },
    note: '',
  },
}

/** Deals's manifest: `sizes.compact.width` and `sizes.wide` (plugins/deals/manifest.ts). */
const COMPACT = 360
const WIDE = { width: 784, height: 800 }
/** The console's pane, as the shell places it inside the panel's 1 px border. */
const PANE = { width: 655, height: 588 }

/** Opens Deals's body in `place` with every offer of the first hunt shown, and measures it. */
async function measure(page: Page, place: 'pane' | 'grown') {
  await page.route('**/v1/actions/deals.*', async (route) => {
    const output = answers[new URL(route.request().url()).pathname.split('/').pop() ?? '']
    await (output === undefined ? route.continue() : route.fulfill({ json: { output } }))
  })
  await page.goto(`/widget.html#/deals?view=focus&place=${place}`)
  await expect(page.getByTestId('offer').first()).toBeVisible()
  await expect(page.getByRole('list', { name: 'What I buy' })).toBeVisible()
  await page
    .getByRole('button', { name: /^All finds/ })
    .first()
    .click()
  await expect(page.getByRole('list', { name: 'All finds' })).toBeVisible()
  return page.locator(`[data-place="${place}"]`).evaluate((el) => {
    const box = el.firstElementChild
    const body = box?.firstElementChild
    const cards = el.querySelector('[data-testid="deals-cards"]')
    if (!(box instanceof HTMLElement) || !(body instanceof HTMLElement) || cards === null) {
      return null
    }
    // The body's narrowest width, as the shell hears it: the measure at its min-content.
    const was = body.style.cssText
    body.style.width = 'min-content'
    body.style.minWidth = '0'
    const narrowest = body.getBoundingClientRect().width
    body.style.cssText = was
    return {
      page: document.documentElement.scrollWidth - window.innerWidth,
      sideways: box.scrollWidth - box.clientWidth,
      narrowest,
      columns: getComputedStyle(cards).gridTemplateColumns.split(' ').length,
      empty: box.clientWidth - cards.getBoundingClientRect().width,
    }
  })
}

for (const width of [PANE.width, COMPACT]) {
  test(`Deals's body with long names fits the pane at ${String(width)} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: PANE.height })
    const fit = await measure(page, 'pane')
    expect(fit?.page).toBeLessThanOrEqual(0)
    expect(fit?.sideways).toBeLessThanOrEqual(0)
    // Its narrowest is inside the compact width it declares, so it never scrolls sideways.
    expect(fit?.narrowest).toBeLessThanOrEqual(COMPACT)
  })
}

test("Deals's body grown sets its cards side by side across the pane", async ({ page }) => {
  await page.setViewportSize(WIDE)
  const fit = await measure(page, 'grown')
  expect(fit?.page).toBeLessThanOrEqual(0)
  expect(fit?.sideways).toBeLessThanOrEqual(0)
  expect(fit?.columns).toBe(2)
  // The cards span the pane less its padding: no more than a third of it stays empty.
  expect(fit?.empty).toBeLessThanOrEqual(WIDE.width / 3)
})
