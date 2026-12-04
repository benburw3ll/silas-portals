// @vitest-environment jsdom
// Deals's body in the console's pane (#1270, ADR-0069 decision 6): with long made-up product
// names, nothing in it holds the body wider than the pane. The pane hears the body's narrowest
// width (its min-content), so one line that never wraps set it at well over the pane. jsdom has
// no layout, so this holds the styles that let every line wrap; apps/ui/e2e/deals.spec.ts
// measures the widths in a browser. Synthetic data only.
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetPageContext, type WidgetPage } from '@silas/ui'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  items,
  overview,
  results,
  shopping,
  type Hunt,
  type Item,
  type Offer,
} from '../contract.ts'
import Widget from '../ui/index.tsx'
import { BUDGET_PLANS, HUNT_EXTRAS, OFFER_EXTRAS } from './defaults.ts'

afterEach(() => {
  cleanup()
})

const AT = '2026-01-05T10:00:00.000Z'
const usd = (minor: number) => ({ minor, currency: 'USD' })
/** 111 characters, with spaces. */
const LONG =
  'Zorbulon ultra-concentrated lavender and cedarwood laundry detergent pods, family size refill pouch, 150 count'
/** 40 characters with no space: a code, or a word no line can break. */
const BARE = 'ZORBULONFAMILYSIZEREFILLSAVINGSCODE20261'
const STORE = 'Synthetic Wholesale Warehouse Club Online Marketplace Outlet'
const LINK = `https://shop.example/${BARE}/${BARE.toLowerCase()}`

const offer = (id: string, over: Partial<Offer> = {}): Offer => ({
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
  ...OFFER_EXTRAS,
  ...over,
})

const hunt = (id: string, query: string, over: Partial<Hunt> = {}): Hunt => ({
  id,
  query,
  itemId: null,
  depth: 'deep',
  generics: true,
  status: 'done',
  askedVia: 'widget',
  baseline: { price: usd(3299), store: null, size: '150 count' },
  summary: `Found it for less at ${STORE}: ${LONG}.`,
  offers: [offer('o1'), offer('o2', { kind: 'coupon' })],
  best: offer('o1'),
  searches: 14,
  costUsd: 0.04,
  error: null,
  createdAt: AT,
  finishedAt: AT,
  ...HUNT_EXTRAS,
  ...over,
})

const item = (id: string, name: string, over: Partial<Item> = {}): Item => ({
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
  ...over,
})

const recent = [
  hunt('h1', LONG),
  hunt('h2', LINK, { status: 'waiting', best: null, offers: [], summary: null }),
  hunt('h3', BARE, { status: 'failed', best: null, offers: [], error: `No price for ${BARE}` }),
  // A hunt answered by code, its winner's store a checked link.
  hunt('h4', LONG, {
    best: offer('o1', { checkedAt: AT }),
    answer: [
      { kind: 'winner', text: `${STORE}: $24.99 for ${LONG}`, tone: 'plain' },
      { kind: 'stack', text: `${BARE} at checkout`, tone: 'good' },
    ],
  }),
]

function show(page: WidgetPage) {
  const core = new MockCore()
  core.handle(overview, () => ({
    items: 2,
    watching: 2,
    queued: 1,
    recent,
    budget: { todayUsd: 0.04, leftUsd: 0.46, quickHuntsLeft: 9, ...BUDGET_PLANS },
  }))
  core.handle(items, () => ({ items: [item('i1', LONG), item('i2', BARE, { amazonNow: null })] }))
  core.handle(results, () => ({ hunt: recent[0] ?? null }))
  core.handle(shopping, () => ({
    shopping: {
      stores: [
        {
          name: STORE,
          shops: true,
          ordered: false,
          freeDeliveryMin: usd(3500),
          delivery: null,
          pickup: true,
          right: 3,
          wrong: 1,
          beaten: 0,
        },
      ],
      memberships: [BARE],
      pickup: true,
      area: null,
      wishes: [`never ${LONG}`],
      cashback: [STORE],
      cards: [],
      saleWeeks: [{ name: STORE, from: '2026-07-08', to: '2026-07-11' }],
    },
    note: '',
  }))
  const widget = createElement(WidgetPageContext.Provider, { value: page }, createElement(Widget))
  const client = core.client({ plugin: 'deals' })
  return render(createElement(CoreProvider, { client, children: widget }))
}

/** The element and its parents up to the body's frame, nearest first. */
function upFrom(el: HTMLElement, root: HTMLElement): HTMLElement[] {
  const chain: HTMLElement[] = []
  for (let at: HTMLElement | null = el; at !== null && at !== root; at = at.parentElement) {
    chain.push(at)
  }
  return chain
}

/**
 * Every element whose own text holds a long name, a link or a code: its words wrap (none of it or
 * its parents keeps one line), a word longer than the line breaks anywhere (overflow-wrap is
 * inherited), and a name cut after its lines carries the whole text on hover.
 */
function expectEveryLongLineWraps(root: HTMLElement) {
  const holders = [...root.querySelectorAll<HTMLElement>('*')].filter((el) =>
    [...el.childNodes].some(
      (n) =>
        n.nodeType === n.TEXT_NODE &&
        [LONG, BARE, STORE].some((s) => (n.textContent ?? '').includes(s)),
    ),
  )
  expect(holders.length).toBeGreaterThan(10)
  for (const el of holders) {
    const chain = upFrom(el, root)
    const text = el.textContent
    expect(
      chain.every((at) => at.style.whiteSpace !== 'nowrap'),
      text,
    ).toBe(true)
    expect(chain.find((at) => at.style.overflowWrap !== '')?.style.overflowWrap, text).toBe(
      'anywhere',
    )
    if (el.style.getPropertyValue('-webkit-line-clamp') !== '') {
      expect(el.style.overflow).toBe('hidden')
      for (const s of [LONG, BARE, STORE]) {
        if (text.includes(s)) expect(el.getAttribute('title'), text).toContain(s)
      }
    }
    // In a row beside a chip, a switch or a price, a name may shrink below its words.
    if (el.parentElement?.style.display === 'flex') expect(el.style.minWidth, text).toBe('0px')
  }
}

describe("Deals's body with long names (#1270)", () => {
  for (const [where, page] of [
    ['in the pane', { page: false }],
    ['in the grown console', { page: true, popIn: () => undefined }],
  ] as const) {
    it(`wraps or cuts every long name, and keeps no line whole, ${where}`, async () => {
      const { container } = show(page)
      await screen.findAllByTestId('offer')
      await screen.findByRole('list', { name: 'What I buy' })
      await screen.findByRole('list', { name: 'Wishes' })
      fireEvent.click(screen.getByRole('button', { name: `Change ${STORE}` }))
      const [all] = screen.getAllByRole('button', { name: /^All finds/ })
      if (all === undefined) throw new Error('no All finds')
      fireEvent.click(all)
      await screen.findByRole('list', { name: 'All finds' })
      const body = container.querySelector<HTMLElement>('[data-testid="deals-cards"]')
      if (body === null) throw new Error('no cards')

      // Nothing keeps a line whole.
      expect(body.querySelectorAll('[style*="nowrap"]')).toHaveLength(0)
      expectEveryLongLineWraps(body)

      // The names cut after their lines keep the whole text on hover.
      expect(within(body).getAllByTitle(LONG).length).toBeGreaterThanOrEqual(3)
      expect(within(body).getByTitle(LINK)).toBeTruthy()
      expect(within(body).getAllByTitle(STORE).length).toBeGreaterThanOrEqual(3)
      // A chip never wraps, so the best deal's store sits beside it and is cut there.
      for (const chip of within(body).getAllByText(/24% less$/)) {
        expect(chip.textContent).not.toContain(STORE)
      }
      // The fields fill their row: a field's own width never sets the body's.
      for (const field of within(body).getAllByRole('textbox')) {
        expect(field.style.width).toBe('100%')
      }
    })
  }
})
