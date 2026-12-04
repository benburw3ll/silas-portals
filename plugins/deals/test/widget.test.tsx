// @vitest-environment jsdom
// Deals's widget against a MockCore: a done hunt's best find, the Find form, and the page layout.
// Synthetic data only.
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetPageContext, type WidgetPage } from '@silas/ui'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { find, items, overview, type Hunt, type Offer } from '../contract.ts'
import { money } from '../ui/format.ts'
import Widget from '../ui/index.tsx'
import { BUDGET_PLANS, HUNT_EXTRAS, OFFER_EXTRAS } from './defaults.ts'

afterEach(() => {
  cleanup()
})

const AT = '2026-01-05T10:00:00.000Z'

const offer: Offer = {
  id: 'o1',
  huntId: 'h1',
  kind: 'generic',
  title: 'Store-brand oat drink, 6 x 1 L',
  store: 'Example Grocer',
  url: 'https://shop.example/oat-drink',
  price: { minor: 1099, currency: 'USD' },
  shipping: null,
  coupon: 'SAVE10',
  size: '6 x 1 L',
  landed: { minor: 989, currency: 'USD' },
  unitPrice: null,
  savings: { minor: 310, currency: 'USD' },
  savingsPct: 24,
  quality: 'equal',
  why: 'The same ingredients as the brand you buy.',
  confidence: 80,
  seenAt: AT,
  ...OFFER_EXTRAS,
}

function hunt(over: Partial<Hunt> = {}): Hunt {
  return {
    id: 'h1',
    query: 'Oat drink 6 x 1 L',
    itemId: null,
    depth: 'quick',
    generics: true,
    status: 'done',
    askedVia: 'widget',
    baseline: { price: { minor: 1299, currency: 'USD' }, store: null, size: '6 x 1 L' },
    summary: null,
    offers: [offer],
    best: offer,
    searches: 4,
    costUsd: 0.03,
    error: null,
    createdAt: AT,
    finishedAt: AT,
    ...HUNT_EXTRAS,
    ...over,
  }
}

function show(core: MockCore, page: WidgetPage = { page: false }) {
  const widget = createElement(WidgetPageContext.Provider, { value: page }, createElement(Widget))
  const client = core.client({ plugin: 'deals' })
  return render(createElement(CoreProvider, { client, children: widget }))
}

function mockCore(recent: Hunt[]) {
  const core = new MockCore()
  core.handle(overview, () => ({
    items: 0,
    watching: 0,
    queued: 0,
    recent,
    budget: { todayUsd: 0.04, leftUsd: 0.46, quickHuntsLeft: 9, ...BUDGET_PLANS },
  }))
  core.handle(items, () => ({ items: [] }))
  return core
}

describe("Deals's widget", () => {
  it("shows a done hunt's best find: store, savings and a link that opens apart", async () => {
    show(mockCore([hunt()]))
    const card = await screen.findByTestId('offer')
    expect(within(card).getByText('Example Grocer')).toBeTruthy()
    expect(within(card).getByText(`Saves ${money(offer.savings)} (24%)`)).toBeTruthy()
    expect(within(card).getByText('Generic')).toBeTruthy()
    expect(within(card).getByText('Same ingredients')).toBeTruthy()
    expect(within(card).getByText('SAVE10')).toBeTruthy()
    const open = within(card).getByRole('link', { name: 'Open' })
    expect(open.getAttribute('href')).toBe('https://shop.example/oat-drink')
    expect(open.getAttribute('target')).toBe('_blank')
    expect(open.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('asks for a hunt with what was typed and shows its note', async () => {
    const core = mockCore([])
    core.handle(find, (input) => ({
      hunt: hunt({ query: input.query, status: 'queued', offers: [], best: null }),
      note: 'Hunting now; the finds come by message in a few minutes.',
    }))
    show(core)
    fireEvent.change(screen.getByRole('textbox', { name: 'Product, or a product link' }), {
      target: { value: 'Oat drink 6 x 1 L' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: 'I pay' }), { target: { value: '12.99' } })
    fireEvent.click(screen.getByRole('switch', { name: 'Search hard' }))
    fireEvent.click(screen.getByRole('button', { name: 'Find' }))
    await screen.findByText('Hunting now; the finds come by message in a few minutes.')
    const call = core.calls.find((c) => c.action === 'deals.find')
    expect(call?.input).toMatchObject({
      query: 'Oat drink 6 x 1 L',
      paid: 12.99,
      depth: 'deep',
      generics: true,
    })
  })

  it('takes the full width and sets its cards side by side on the page', async () => {
    const { container } = show(mockCore([hunt()]), { page: true, popIn: () => undefined })
    await screen.findByTestId('offer')
    expect(container.querySelector('[data-wb-page="wide"]')).not.toBeNull()
    expect(screen.getByTestId('deals-cards').style.display).toBe('grid')
  })
})
