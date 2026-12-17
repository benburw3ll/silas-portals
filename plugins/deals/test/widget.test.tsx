// @vitest-environment jsdom
// Deals's widget against a MockCore: a hunt's answer and its one button, the offer card's total and
// stack, the shopping profile, the Find form, and the page layout. Synthetic data only.
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetPageContext, type WidgetPage } from '@silas/ui'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  find,
  items,
  overview,
  results,
  shopping,
  updated,
  watch,
  type Discount,
  type Hunt,
  type Offer,
  type Shopping,
} from '../contract.ts'
import { money } from '../ui/format.ts'
import Widget from '../ui/index.tsx'
import { BUDGET_PLANS, HUNT_EXTRAS, OFFER_EXTRAS } from './defaults.ts'

afterEach(() => {
  cleanup()
})

const AT = '2026-01-05T10:00:00.000Z'
const usd = (minor: number) => ({ minor, currency: 'USD' })

/** One layer of a stack that counts at checkout, unless given otherwise. */
function discount(over: Partial<Discount>): Discount {
  return {
    layer: 'store_code',
    label: 'A store coupon',
    amount: null,
    pct: null,
    cap: null,
    minOrder: null,
    firstOrder: false,
    newCustomer: false,
    channel: 'online',
    when: 'checkout',
    expiresOn: null,
    source: null,
    applies: true,
    off: null,
    why: null,
    needs: null,
    ...over,
  }
}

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
  core.handle(shopping, () => ({ shopping: EMPTY_PROFILE, note: '' }))
  return core
}

const EMPTY_PROFILE: Shopping = {
  stores: [],
  memberships: [],
  pickup: false,
  area: null,
  wishes: [],
  cashback: [],
  cards: [],
  saleWeeks: [],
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

  it('shows a second-hand find’s condition as a chip after its saving, and none for a new one (#1431)', async () => {
    const used: Offer = {
      ...offer,
      id: 'o2',
      huntId: 'h2',
      store: 'Example Outlet',
      condition: 'used',
    }
    show(mockCore([hunt({ id: 'h2', offers: [used], best: used }), hunt()]))
    const [second, plain] = await screen.findAllByTestId('offer')
    if (second === undefined || plain === undefined) throw new Error('no finds')
    // The chip's words sit in its own span inside the chip, in the row of chips.
    const row = within(second).getByText('Used').parentElement?.parentElement
    const chips = Array.from(row?.children ?? [])
    expect(chips.map((c) => c.textContent)).toEqual([
      `Saves ${money(offer.savings)} (24%)`,
      'Used',
      'Generic',
      'Same ingredients',
    ])
    expect(within(plain).queryByText(/^(Used|Refurbished|Open box)$/)).toBeNull()
  })

  it('asks for a hunt with what was typed, and says it is queued until Hunts shows it done', async () => {
    const recent: Hunt[] = []
    const core = mockCore(recent)
    const queued = hunt({ status: 'queued', offers: [], best: null, finishedAt: null })
    core.handle(find, (input) => {
      recent.push({ ...queued, query: input.query })
      // Silas's words: the body never shows them (an action's name, a frozen budget figure).
      return { hunt: queued, note: 'The hunt is queued, and in deals.results.' }
    })
    show(core)
    fireEvent.change(screen.getByRole('textbox', { name: 'Product, or a product link' }), {
      target: { value: 'Oat drink 6 x 1 L' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: 'I pay' }), { target: { value: '12.99' } })
    // What Search hard runs shows only while it is on (#1431).
    expect(screen.queryByTestId('search-hard')).toBeNull()
    fireEvent.click(screen.getByRole('switch', { name: 'Search hard' }))
    expect(screen.getByTestId('search-hard').textContent).toMatch(/used.*few minutes/)
    fireEvent.click(screen.getByRole('button', { name: 'Find' }))
    await screen.findByText('Queued: follow it under Hunts.')
    expect(document.body.textContent).not.toContain('deals.results')
    // The hunt finishes: the line goes once Hunts lists it done.
    recent[0] = hunt()
    core.emit(updated, { items: 0, watching: 0, queued: 0, at: AT })
    await waitFor(() => {
      expect(screen.queryByText('Queued: follow it under Hunts.')).toBeNull()
    })
    // Newer hunts push it off Hunts: the line stays gone.
    recent.length = 0
    core.emit(updated, { items: 0, watching: 0, queued: 0, at: AT })
    await screen.findByText('No hunts yet. Name something above and press Find.')
    expect(screen.queryByText('Queued: follow it under Hunts.')).toBeNull()
    const call = core.calls.find((c) => c.action === 'deals.find')
    expect(call?.input).toMatchObject({
      query: 'Oat drink 6 x 1 L',
      paid: 12.99,
      depth: 'deep',
      generics: true,
    })
  })

  it('drops "Queued" once newer hunts push the asked one off Hunts before it ends', async () => {
    const recent: Hunt[] = []
    const core = mockCore(recent)
    const queued = hunt({ status: 'queued', offers: [], best: null, finishedAt: null })
    let asks = 0
    core.handle(find, () => {
      // The first ask queues it; asked again while open, the server answers the same hunt.
      if (asks++ === 0) recent.push(queued)
      return { hunt: queued, note: '' }
    })
    show(core)
    const ask = () => {
      fireEvent.change(screen.getByRole('textbox', { name: 'Product, or a product link' }), {
        target: { value: 'Oat drink 6 x 1 L' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Find' }))
    }
    ask()
    await screen.findByText('Queued: follow it under Hunts.')
    // Five newer hunts fill Hunts while the asked one still waits its turn.
    recent.splice(
      0,
      recent.length,
      ...[2, 3, 4, 5, 6].map((n) => ({
        ...queued,
        id: `h${String(n)}`,
        query: `Item ${String(n)}`,
      })),
    )
    core.emit(updated, { items: 0, watching: 0, queued: 6, at: AT })
    await screen.findByText('Item 6')
    expect(screen.queryByText('Queued: follow it under Hunts.')).toBeNull()
    // Asked again while it is still open, off Hunts: the line says it is on its way.
    ask()
    await waitFor(() => {
      expect(asks).toBe(2)
    })
    await screen.findByText('Queued: follow it under Hunts.')
  })

  it('says "fees unknown" in amber for an unknown fee, never a total (#1165)', async () => {
    const known: Offer = {
      ...offer,
      id: 'o2',
      store: 'Store B',
      shipping: usd(0),
      landedKnown: true,
      shortOfFree: usd(600),
    }
    show(mockCore([hunt(), hunt({ id: 'h2', offers: [known], best: known })]))
    const [card, second] = await screen.findAllByTestId('offer')
    if (card === undefined || second === undefined) throw new Error('no finds')
    expect(within(card).getByText('fees unknown').style.color).toBe('var(--wb-tone-warn-to)')
    expect(within(second).queryByText('fees unknown')).toBeNull()
    expect(second.textContent).toContain('free delivery')
    expect(second.textContent).toContain(`Under the free-delivery minimum by ${money(usd(600))}`)
  })

  it('lists the stack layer by layer, with the price today and after (#1187)', async () => {
    const stacked: Offer = {
      ...offer,
      landed: usd(2080),
      landedKnown: true,
      shipping: usd(0),
      after: usd(1538),
      repeat: usd(3040),
      coupon: '35% off a first autoship',
      discounts: [
        discount({ label: '35% off a first autoship', off: usd(1120) }),
        discount({ label: '2% cashback', when: 'after_purchase', off: usd(42) }),
        discount({ label: "$5 off from the maker's mailer", when: 'mailed', off: usd(500) }),
        discount({
          label: '$20 off a $49 order',
          applies: false,
          off: null,
          why: `needs ${money(usd(1700))} more`,
          needs: usd(1700),
        }),
      ],
    }
    show(mockCore([hunt({ offers: [stacked], best: stacked })]))
    const card = await screen.findByTestId('offer')
    const layers = within(within(card).getByRole('list', { name: 'Discounts' })).getAllByRole(
      'listitem',
    )
    expect(layers.map((l) => l.textContent)).toEqual([
      `35% off a first autoship−${money(usd(1120))}`,
      `2% cashback−${money(usd(42))} back later`,
      `$5 off from the maker's mailer−${money(usd(500))} mailed`,
      `$20 off a $49 order · needs ${money(usd(1700))} more`,
    ])
    expect(layers[3]?.getAttribute('data-applies')).toBe('false')
    const prices = card.querySelector('dl[aria-label="Prices"]')
    expect(prices?.textContent).toBe(
      `Today${money(usd(2080))}After${money(usd(1538))} once ${money(usd(542))} comes backNext order${money(usd(3040))}`,
    )
    expect(within(card).queryByText('fees unknown')).toBeNull()
  })

  it("leads a hunt's card with its answer and folds the finds under it (#1171)", async () => {
    const checked: Offer = { ...offer, checkedAt: AT }
    const said: Hunt['answer'] = [
      { kind: 'winner', text: `Example Grocer: ${money(usd(989))} for 6 x 1 L`, tone: 'plain' },
      { kind: 'total', text: 'Delivery and fees unknown', tone: 'warn' },
      { kind: 'compare', text: `${money(usd(310))} less than you pay`, tone: 'good' },
      { kind: 'why', text: 'The same ingredients as the brand you buy.', tone: 'plain' },
    ]
    const answered = hunt({ best: checked, offers: [checked], answer: said })
    const core = mockCore([answered])
    core.handle(results, () => ({ hunt: answered }))
    core.handle(watch, (input) => ({
      item: {
        id: 'i1',
        name: input.name,
        brand: null,
        size: null,
        store: null,
        url: null,
        lastPrice: null,
        bought: 0,
        lastBoughtAt: null,
        everyDays: null,
        nextAt: null,
        watch: true,
        source: 'hunt' as const,
        lastHuntAt: null,
        best: null,
      },
    }))
    show(core)
    const answer = await screen.findByRole('list', { name: 'Answer' })
    const lines = within(answer).getAllByRole('listitem')
    expect(lines.map((l) => l.getAttribute('data-kind'))).toEqual(said.map((l) => l.kind))
    expect(lines.map((l) => l.textContent)).toEqual(said.map((l) => l.text))
    expect(lines[1]?.style.color).toBe('var(--wb-tone-warn-to)')
    expect(lines[2]?.style.color).toBe('var(--wb-tone-good-to)')
    // The winner's store is the link to its checked page.
    const store = within(answer).getByRole('link', { name: 'Example Grocer' })
    expect(store.getAttribute('href')).toBe(offer.url)
    // The finds fold under the answer.
    expect(screen.queryByTestId('offer')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'All finds (1)' }))
    const all = await screen.findByRole('list', { name: 'All finds' })
    expect(within(all).getAllByTestId('offer')).toHaveLength(1)
    // Watch it is the body's now, and links the hunt to what it watches.
    fireEvent.click(screen.getByRole('button', { name: 'Watch it' }))
    await screen.findByText(/^Watching it/)
    expect(core.calls.find((c) => c.action === 'deals.watch')?.input).toMatchObject({
      name: 'Oat drink 6 x 1 L',
      paid: 12.99,
      currency: 'USD',
      watch: true,
      huntId: 'h1',
    })
  })

  it("links only the winner's store's first plain occurrence, and nothing without it", async () => {
    const store = 'Store A+ (B)'
    const atA: Offer = { ...offer, store, checkedAt: AT }
    const atC: Offer = { ...offer, id: 'o3', huntId: 'h2', store: 'Store C', checkedAt: AT }
    const winner = (text: string): Hunt['answer'] => [{ kind: 'winner', text, tone: 'plain' }]
    const twice = `${store}: ${money(usd(989))}, less than ${store} in town`
    show(
      mockCore([
        hunt({ best: atA, offers: [atA], answer: winner(twice) }),
        hunt({ id: 'h2', best: atC, offers: [atC], answer: winner('Another store for less') }),
      ]),
    )
    const [first, second] = await screen.findAllByRole('list', { name: 'Answer' })
    if (first === undefined || second === undefined) throw new Error('no answers')
    const line = within(first).getByRole('listitem')
    const links = within(line).getAllByRole('link')
    expect(links.map((l) => l.textContent)).toEqual([store])
    expect(line.firstChild).toBe(links[0])
    expect(line.textContent).toBe(twice)
    // A line without the store is plain text.
    expect(within(second).queryByRole('link')).toBeNull()
    expect(second.textContent).toBe('Another store for less')
  })

  it("opens a find's page only on a press, the newest hunt's link the primary one (#1170)", async () => {
    const atB: Offer = {
      ...offer,
      id: 'o2',
      huntId: 'h2',
      store: 'Store B',
      url: 'https://shop.example/store-b-find',
      checkedAt: AT,
    }
    const said = (text: string): Hunt['answer'] => [{ kind: 'winner', text, tone: 'plain' }]
    const core = mockCore([
      // The newest answered hunt: its act is the one primary button on screen.
      hunt({
        id: 'h2',
        best: atB,
        offers: [atB],
        answer: said('Store B for less'),
        act: { kind: 'open', label: 'Open Store B', offerId: 'o2', url: atB.url ?? '' },
      }),
      // An older one: its act is a quiet link.
      hunt({
        answer: said('Example Grocer for less'),
        act: {
          kind: 'open',
          label: 'Open Example Grocer',
          offerId: 'o1',
          url: 'https://shop.example/oat-drink',
        },
      }),
    ])
    show(core)
    const open = await screen.findByRole('link', { name: 'Open Example Grocer' })
    expect(open.getAttribute('href')).toBe('https://shop.example/oat-drink')
    expect(open.getAttribute('target')).toBe('_blank')
    const lead = screen.getByRole('link', { name: 'Open Store B' })
    expect(lead.getAttribute('data-primary')).toBe('true')
    expect(open.getAttribute('data-primary')).toBe('false')
    expect(open.style.background).toBe('var(--wb-control-bg)')
    expect(document.querySelectorAll('[data-primary="true"]')).toHaveLength(1)
    // No basket: it went with Amazon (ADR-0091).
    expect(screen.queryByRole('button', { name: /basket/i })).toBeNull()
  })

  it("shows a hunt's verdict line once, from its timing (#1168)", async () => {
    const timing = { verdict: 'wait' as const, fact: '12% over what you paid' }
    const winner = {
      kind: 'winner' as const,
      text: 'Example Grocer for less',
      tone: 'plain' as const,
    }
    show(
      mockCore([
        // Worked out with its timing: the answer has the line.
        hunt({
          timing,
          answer: [winner, { kind: 'timing', text: 'Wait: 12% over what you paid', tone: 'warn' }],
        }),
        // An answer without the line: the card adds it from the timing, once.
        hunt({ id: 'h2', timing, answer: [winner] }),
      ]),
    )
    const answers = await screen.findAllByRole('list', { name: 'Answer' })
    expect(answers).toHaveLength(2)
    for (const answer of answers) {
      const lines = within(answer).getAllByRole('listitem')
      const verdicts = lines.filter((l) => l.getAttribute('data-kind') === 'timing')
      expect(verdicts.map((l) => l.textContent)).toEqual(['Wait: 12% over what you paid'])
      expect(verdicts[0]?.style.color).toBe('var(--wb-tone-warn-to)')
    }
  })

  it("marks a hunt the owner's own find beat, with no button to act on it (#1169)", async () => {
    show(
      mockCore([
        hunt({
          answer: [{ kind: 'winner', text: 'Example Grocer for less', tone: 'plain' }],
          act: { kind: 'open', label: 'Open Example Grocer', offerId: 'o1', url: offer.url ?? '' },
          beatenBy: { store: 'Store A', price: usd(899), coupon: 'a clip coupon', at: AT },
        }),
      ]),
    )
    const answer = await screen.findByRole('list', { name: 'Answer' })
    const beaten = within(answer)
      .getAllByRole('listitem')
      .filter((l) => l.getAttribute('data-kind') === 'beaten')
    expect(beaten.map((l) => l.textContent)).toEqual([
      `Beaten by your find: ${money(usd(899))} at Store A with a clip coupon`,
    ])
    expect(screen.queryByRole('link', { name: 'Open Example Grocer' })).toBeNull()
  })

  it('shows the shopping profile and changes it through deals.shopping (#1161)', async () => {
    const profile: Shopping = {
      stores: [
        {
          name: 'Store A',
          shops: true,
          ordered: true,
          freeDeliveryMin: usd(3500),
          delivery: usd(599),
          pickup: false,
          right: 2,
          wrong: 0,
          beaten: 1,
        },
      ],
      memberships: ['Example Club'],
      pickup: false,
      area: null,
      wishes: ['always check coupons'],
      cashback: [],
      cards: [],
      saleWeeks: [{ name: 'Example Sale', from: '2026-07-08', to: '2026-07-11' }],
    }
    const core = mockCore([])
    core.handle(shopping, (input) => {
      for (const name of input.add?.stores ?? []) {
        // Added with nothing said about ordering there.
        profile.stores.push({
          name,
          shops: true,
          ordered: null,
          freeDeliveryMin: null,
          delivery: null,
          pickup: false,
          right: 0,
          wrong: 0,
          beaten: 0,
        })
      }
      const gone = input.remove?.memberships ?? []
      profile.memberships = profile.memberships.filter((m) => !gone.includes(m))
      return { shopping: profile, note: input.add === undefined ? '' : 'Added Store B.' }
    })
    show(core)
    const card = await screen.findByRole('region', { name: 'Where I shop' })
    const a = await within(card).findByText('Store A')
    const row = a.closest('li')
    if (row === null) throw new Error('no store row')
    expect(row.textContent).toContain(`free delivery from ${money(usd(3500))}`)
    expect(row.querySelector('[data-record]')?.textContent).toBe('2 right · 1 beaten by your finds')
    expect(within(card).getByText('Example Club')).toBeTruthy()
    expect(within(card).getByText('always check coupons')).toBeTruthy()
    expect(within(card).getByText('Example Sale')).toBeTruthy()

    fireEvent.change(within(card).getByRole('textbox', { name: 'Add a store you shop at' }), {
      target: { value: 'Store B' },
    })
    fireEvent.submit(within(card).getByRole('form', { name: 'Add a store you shop at' }))
    const b = await within(card).findByText('Store B')
    expect(within(card).getByRole('status').textContent).toBe('Added Store B.')
    // Not said: the card says nothing about ordering there.
    expect(row.textContent).toContain('ordered before')
    expect(b.closest('li')?.textContent).not.toMatch(/ordered before|never ordered there/)
    fireEvent.click(within(card).getByRole('button', { name: 'Remove Example Club' }))
    await waitFor(() => {
      expect(within(card).queryByText('Example Club')).toBeNull()
    })
    fireEvent.click(within(card).getByRole('switch', { name: 'Pickup is fine' }))
    await waitFor(() => {
      expect(writes()).toHaveLength(3)
    })
    fireEvent.click(within(card).getByRole('button', { name: 'Change Store A' }))
    fireEvent.change(within(card).getByRole('textbox', { name: 'Free delivery from' }), {
      target: { value: '49' },
    })
    fireEvent.submit(within(card).getByRole('form', { name: 'Delivery at Store A' }))
    await waitFor(() => {
      expect(writes()).toEqual([
        { add: { stores: ['Store B'] } },
        { remove: { memberships: ['Example Club'] } },
        { pickup: true },
        { store: { name: 'Store A', freeDeliveryMin: 49, delivery: 5.99, currency: 'USD' } },
      ])
    })

    /** What the card asked to change, without its reads. */
    function writes() {
      return core.calls
        .filter((c) => c.action === 'deals.shopping')
        .map((c) => c.input)
        .filter((i) => typeof i === 'object' && i !== null && Object.keys(i).length > 0)
    }
  })

  it('names a sale’s two dates and each watch switch in words (#1504)', async () => {
    const core = mockCore([])
    core.handle(items, () => ({
      items: [
        {
          id: 'i1',
          name: 'Oat drink',
          brand: null,
          size: null,
          store: null,
          url: null,
          lastPrice: null,
          bought: 2,
          lastBoughtAt: AT,
          everyDays: null,
          nextAt: null,
          watch: false,
          source: 'receipt' as const,
          lastHuntAt: null,
          best: null,
        },
      ],
    }))
    show(core)
    const card = await screen.findByRole('region', { name: 'Where I shop' })
    // Each date box sits under its own words; the form and its name box no longer share one.
    expect((await within(card).findByLabelText('First day')).getAttribute('type')).toBe('date')
    expect(within(card).getByLabelText('Last day').getAttribute('type')).toBe('date')
    expect(within(card).getByRole('textbox', { name: 'Add a sale' })).toBeTruthy()
    expect(within(card).queryByRole('form', { name: 'Add a sale' })).toBeNull()
    const row = within(await screen.findByRole('list', { name: 'What I buy' }))
    expect(row.getByRole('switch', { name: 'Watch Oat drink' })).toBeTruthy()
    expect(row.getByText('Watch')).toBeTruthy()
  })

  describe('the coupon’s Copy', () => {
    afterEach(() => {
      vi.useRealTimers()
      Reflect.deleteProperty(navigator, 'clipboard')
    })
    const copyWith = async (writeText: () => Promise<void>) => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
      show(mockCore([hunt()]))
      const card = await screen.findByTestId('offer')
      vi.useFakeTimers()
      fireEvent.click(within(card).getByRole('button', { name: 'Copy' }))
      await act(async () => {
        await Promise.resolve()
      })
      return within(card)
    }

    it('says Copied, then Copy again two seconds later', async () => {
      const card = await copyWith(() => Promise.resolve())
      expect(card.getByRole('button', { name: 'Copied' })).toBeTruthy()
      act(() => {
        vi.advanceTimersByTime(2_000)
      })
      expect(card.getByRole('button', { name: 'Copy' })).toBeTruthy()
    })

    it('says it couldn’t copy when the clipboard refuses, then Copy again', async () => {
      const card = await copyWith(() => Promise.reject(new Error('refused')))
      expect(card.getByRole('button', { name: 'Couldn’t copy' })).toBeTruthy()
      act(() => {
        vi.advanceTimersByTime(2_000)
      })
      expect(card.getByRole('button', { name: 'Copy' })).toBeTruthy()
    })
  })

  it('says what a quick and a deep hunt cost at most, rounded up to the cent (#1167)', async () => {
    const core = mockCore([])
    core.handle(overview, () => ({
      items: 0,
      watching: 0,
      queued: 0,
      recent: [],
      budget: { todayUsd: 0, leftUsd: 1, quickHuntsLeft: 7, quickUsd: 0.1241, deepUsd: 0.28 },
    }))
    show(core)
    const ceiling = await screen.findByTestId('hunt-ceiling')
    expect(ceiling.textContent).toBe(
      `A quick hunt costs at most ${money(usd(13))}, a deep one ${money(usd(28))}`,
    )
  })

  it('takes the full width and sets its cards side by side on the page', async () => {
    const { container } = show(mockCore([hunt()]), { page: true, popIn: () => undefined })
    await screen.findByTestId('offer')
    expect(container.querySelector('[data-wb-page="wide"]')).not.toBeNull()
    expect(screen.getByTestId('deals-cards').style.display).toBe('grid')
  })
})
