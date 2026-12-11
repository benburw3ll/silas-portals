import { ActionError, type AiReply, type AiRequest } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { describe, expect, it, vi } from 'vitest'
import { readChecks, runHunt, STRUCTURE_RETRY_MS, UNCONFIRMED } from '../server/hunt.ts'
import { landed } from '../server/money.ts'
import type { HuntRequest } from '../server/types.ts'
import { NO_SHOPPING } from './defaults.ts'

const request = (over: Partial<HuntRequest> = {}): HuntRequest => ({
  id: 'h1',
  query: 'Example Oats 24 oz',
  depth: 'quick',
  generics: true,
  baseline: { price: { minor: 599, currency: 'USD' }, store: 'Shop A', size: '24 oz' },
  avoid: [],
  wrong: [],
  shopping: NO_SHOPPING,
  ...over,
})

/** The page check's request: it opens pages and searches nothing (#1167). */
const isCheck = (r: AiRequest): boolean => r.web?.maxSearches === 0

/** An angle's search; the page check opens nothing unless a test says so. */
const searched = (r?: AiRequest): Partial<AiReply> =>
  r !== undefined && isCheck(r)
    ? { text: '', usd: 0, web: { searches: 0, fetches: 0, sources: [] } }
    : {
        text: 'FIND | same | Shop B | Example Oats 24 oz | 4.99 USD | 24 oz | free | none | https://shop-b.example/p/oats | same product',
        usd: 0.02,
        web: {
          searches: 3,
          fetches: 0,
          sources: [{ url: 'https://www.shop-b.example/p/oats', title: 'Oats' }],
        },
      }

const found = (over: Record<string, unknown> = {}) => ({
  kind: 'same',
  condition: 'new',
  title: 'Example Oats 24 oz',
  store: 'Shop B',
  url: 'https://shop-b.example/p/oats?utm_source=feed',
  currency: 'usd',
  price: 4.99,
  shipping: 0,
  freeShipMin: null,
  freeShipWith: null,
  coupon: null,
  discounts: [],
  priceIncludesCoupon: false,
  size: '24 oz',
  quality: 'same',
  why: 'The same oats for less.',
  confidence: 90,
  ...over,
})

/** One discount as the structuring call writes it (#1187). */
const disc = (over: Record<string, unknown> = {}) => ({
  layer: 'store_code',
  label: 'SAVE',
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
  ...over,
})

const structured = (offers: unknown[]) => () => ({
  summary: 'Shop B has it for 4.99.',
  product: { name: 'Example Oats', brand: 'Example', size: '24 oz' },
  offers,
})

describe('runHunt', () => {
  it('runs one search per angle, then turns the notes into offers with their links', async () => {
    const f = fakeContext({
      reply: searched,
      json: structured([
        found(),
        found({ store: 'Shop C', title: 'Store Oats', kind: 'generic', quality: 'comparable' }),
      ]),
    })
    const out = await runHunt(request(), f.ctx)

    // Stores, coupons and generics, three searches each.
    const searches = f.asked.filter((r: AiRequest) => r.web !== undefined && !isCheck(r))
    expect(searches).toHaveLength(3)
    expect(searches[0]?.web?.maxSearches).toBe(3)
    expect(out.searches).toBe(9)
    expect(out.costUsd).toBeCloseTo(0.06)
    expect(out.checks).toEqual({ coupons: true, pages: 0, leftOut: 0 })
    expect(out.offers[0]).toMatchObject({
      store: 'Shop B',
      url: 'https://shop-b.example/p/oats',
      price: { minor: 499, currency: 'USD' },
      shipping: { minor: 0, currency: 'USD' },
      confidence: 90,
    })
    expect(out.product?.brand).toBe('Example')
  })

  /**
   * Four finds at shops b to e (each with its overrides, when given), and each page check's line
   * by the site it may open.
   */
  const checking = (
    says: Record<string, { line: string; opened?: boolean }>,
    over: readonly Record<string, unknown>[] = [],
  ) => {
    const NOW = new Date('2026-03-04T10:00:00.000Z')
    const shops = ['b', 'c', 'd', 'e'].map((s) => ({
      url: `https://shop-${s}.example/p/oats`,
      title: 'Oats',
    }))
    const f = fakeContext({
      now: NOW,
      reply: (r) => {
        if (!isCheck(r)) return { ...searched(r), web: { searches: 3, fetches: 0, sources: shops } }
        const site = r.web?.allowedDomains?.[0] ?? ''
        const page = says[site]
        const opened = page !== undefined && page.opened !== false
        return {
          text: page?.line ?? '',
          usd: 0.002,
          web: {
            searches: 0,
            fetches: opened ? 1 : 0,
            sources: opened ? [{ url: `https://www.${site}/p/oats`, title: 'Oats' }] : [],
          },
        }
      },
      json: structured([
        found(over[0]),
        found({ store: 'Shop C', url: shops[1]?.url, price: 4.79, ...over[1] }),
        found({ store: 'Shop D', url: shops[2]?.url, price: 4.59, ...over[2] }),
        found({ store: 'Shop E', url: shops[3]?.url, price: 5.19, ...over[3] }),
      ]),
    })
    return { f, at: NOW.toISOString() }
  }

  it("opens the top three finds' pages one call each: a page's price corrects its find, another product drops out, and the rest carry their checked time (#1167)", async () => {
    // In the first ranking's order: Shop D, Shop C, Shop B. Shop E is fourth.
    const { f, at } = checking({
      'shop-d.example': { line: 'CHECK | 1 | 4.59 USD | 12 oz | yes | other' },
      'shop-c.example': { line: 'CHECK | 1 | 5.29 USD | 24 oz | yes | same' },
      'shop-b.example': { line: 'CHECK | 1 | 4.99 USD | 24 oz | yes | same' },
    })
    const out = await runHunt(request(), f.ctx)

    const checks = f.asked.filter(isCheck)
    expect(checks.map((r) => r.web)).toEqual(
      ['shop-d.example', 'shop-c.example', 'shop-b.example'].map((site) => ({
        maxSearches: 0,
        maxFetches: 1,
        allowedDomains: [site],
      })),
    )
    expect(checks[0]).toMatchObject({ model: 'claude-haiku-5-5', maxTokens: 1500 })
    expect(checks[0]?.messages[0]?.content).toContain('https://shop-d.example/p/oats')
    expect(checks[0]?.messages[0]?.content).not.toContain('shop-c.example')
    expect(out.offers.map((o) => [o.store, o.price.minor, o.checkedAt ?? null])).toEqual([
      ['Shop B', 499, at],
      ['Shop C', 529, at],
      ['Shop E', 519, null],
    ])
    expect(out.checks).toEqual({ coupons: true, pages: 3, leftOut: 0 })
    expect(out.costUsd).toBeCloseTo(0.06 + 0.006)
    expect(out.summary).toMatch(/1 price changed, 1 find dropped out/)
  })

  it("stamps nothing from a page that never opened, a line for another find, or a price far from the search's (#1167)", async () => {
    const { f } = checking({
      // Shop D's page names another find's number: it can't speak for that one, nor for itself.
      'shop-d.example': { line: 'CHECK | 2 | 1.99 USD | 24 oz | yes | same' },
      // Shop C's reply has a line but no page opened.
      'shop-c.example': { line: 'CHECK | 1 | 3.99 USD | 24 oz | yes | same', opened: false },
      // Shop B's page gives a price under half of the search's.
      'shop-b.example': { line: 'CHECK | 1 | 1.99 USD | 24 oz | yes | same' },
    })
    const out = await runHunt(request(), f.ctx)
    expect(out.offers.map((o) => [o.store, o.price.minor, o.checkedAt ?? null])).toEqual([
      ['Shop B', 499, null],
      ['Shop C', 479, null],
      ['Shop D', 459, null],
      ['Shop E', 519, null],
    ])
    expect(out.checks.pages).toBe(2)
  })

  it("takes each find's condition from the notes, and its own page's over them (#1431)", async () => {
    // In the first ranking's order: Shop D (open box), Shop B and Shop E; Shop C, used and not
    // 15% under new, ranks after them and is not checked.
    const { f } = checking(
      {
        'shop-d.example': {
          line: 'CHECK | 1 | 4.59 USD | 24 oz | yes | same | Refurbished, grade A',
        },
      },
      [{}, { condition: 'used' }, { condition: 'open_box' }],
    )
    const out = await runHunt(request(), f.ctx)
    expect(Object.fromEntries(out.offers.map((o) => [o.store, o.condition]))).toEqual({
      'Shop B': 'new',
      'Shop C': 'used',
      'Shop D': 'refurbished',
      'Shop E': 'new',
    })
    // Shop B's check ran and opened nothing: its why says so, once. Shop C's never ran.
    const why = (store: string) => out.offers.find((o) => o.store === store)?.why
    expect(why('Shop B')).toBe(`The same oats for less. ${UNCONFIRMED}`)
    expect(why('Shop C')).toBe('The same oats for less.')
  })

  it.each([
    ['left out and counted when no page confirmed it', false],
    ['kept when its own page confirmed it', true],
  ])('a find priced far below the rest is %s (#1431)', async (_w, confirmed) => {
    const line = 'CHECK | 1 | 1.99 USD | 24 oz | yes | same | new'
    const { f } = checking(confirmed ? { 'shop-e.example': { line } } : {}, [
      {},
      {},
      {},
      { price: 1.99 },
    ])
    const out = await runHunt(request(), f.ctx)
    expect(out.offers.some((o) => o.store === 'Shop E')).toBe(confirmed)
    expect(out.checks.leftOut).toBe(confirmed ? 0 : 1)
    expect(
      out.summary.includes(
        '1 find left out: priced far below the rest and not confirmed on its own page.',
      ),
    ).toBe(!confirmed)
  })

  it('searches hard three angles at a time after the stores, and a refusal starts no later wave (#1431)', async () => {
    const f = fakeContext({
      reply: (r) => {
        const asks = r.messages[0]?.content
        if (!isCheck(r) && typeof asks === 'string' && asks.includes('Bigger packs')) {
          throw new ActionError('ai_cap_reached', 'The daily AI cap is reached.', 429)
        }
        return searched(r)
      },
      json: structured([found()]),
    })
    const out = await runHunt(request({ depth: 'deep' }), f.ctx)
    // Stores, then coupons, bulk and generics together; the bulk refusal stops used, refurb, odd.
    const searches = f.asked.filter((r) => r.web !== undefined && !isCheck(r))
    expect(searches.map((r) => r.web?.maxSearches)).toEqual([4, 4, 4, 4])
    expect(out.searches).toBe(9)
    expect(out.checks.coupons).toBe(true)
    expect(out.summary).toContain(
      'the bulk, used, refurb and odd searches did not run (The daily AI cap is reached.)',
    )
  })

  it('reads a page price with a comma for decimals or for thousands', () => {
    const price = (p: string) => readChecks(`CHECK | 1 | ${p} | 24 oz | yes | same`).get(1)?.price
    expect(price('12,99 EUR')).toBe(12.99)
    expect(price('1,299 USD')).toBe(1299)
    expect(price('1.299,00 EUR')).toBe(1299)
    expect(price('1,299.00 USD')).toBe(1299)
    expect(price('23.99 USD')).toBe(23.99)
    expect(price('unknown')).toBeNull()
  })

  it('drops a link the searches never returned, and caps its confidence', async () => {
    const f = fakeContext({
      reply: searched,
      json: structured([found({ url: 'https://elsewhere.example/p/oats' })]),
    })
    const out = await runHunt(request(), f.ctx)
    expect(out.offers[0]).toMatchObject({ url: null, confidence: 40 })
  })

  it('speaks to the owner as "you", whatever the model wrote (#1160)', async () => {
    const f = fakeContext({
      reply: searched,
      json: () => ({
        ...structured([found({ why: "The owner pays more now, and the owner isn't a member." })])(),
        summary: "The owner's price was not given. Shop B beats what the owner pays.",
      }),
    })
    const out = await runHunt(request(), f.ctx)
    expect(out.summary).toBe('Your price was not given. Shop B beats what you pay.')
    // Its page check found nothing for it, so the why says so after the model's words.
    expect(out.offers[0]?.why).toBe(`You pay more now, and you aren't a member. ${UNCONFIRMED}`)
  })

  it.each([
    [
      'an order under its minimum',
      { price: 32.28, discounts: [disc({ amount: 20, minOrder: 49 })] },
      3228,
    ],
    [
      'a price that has it off already',
      {
        price: 29.05,
        discounts: [disc({ layer: 'subscription_repeat', pct: 18 })],
        priceIncludesCoupon: true,
      },
      2905,
    ],
    ['a percent, up to its cap', { price: 70, discounts: [disc({ pct: 35, cap: 20 })] }, 5000],
    [
      'a first order only',
      {
        price: 70,
        discounts: [disc({ layer: 'subscription_first', pct: 35, cap: 20, firstOrder: true })],
      },
      7000,
    ],
  ])(
    'takes a coupon off once, and only when the order can use it: %s (#1186)',
    async (_w, over, end) => {
      const f = fakeContext({
        reply: searched,
        json: structured([found({ coupon: 'SAVE, with its terms', ...over })]),
      })
      const [offer] = (await runHunt(request(), f.ctx)).offers
      if (offer === undefined) throw new Error('no offer')
      expect(landed(offer)).toEqual({ minor: end, currency: 'USD' })
      expect(offer.coupon).toBe(
        `SAVE, with its terms${'priceIncludesCoupon' in over ? ' (already in the price)' : ''}`,
      )
    },
  )

  it("fills delivery by the store's free-delivery minimum: free at or over it, under the minimum below (#1165)", async () => {
    const usd = (minor: number) => ({ minor, currency: 'USD' })
    const shopB = {
      name: 'Shop B',
      shops: true,
      ordered: true,
      freeDeliveryMin: usd(3500),
      delivery: usd(599),
      pickup: false,
      right: 0,
      wrong: 0,
      beaten: 0,
    }
    const f = fakeContext({
      reply: searched,
      json: structured([
        found({ title: 'Example Oats 6 pack', price: 35, shipping: null }),
        found({ title: 'Example Oats 5 pack', price: 32, shipping: null }),
        // A minimum only the page gave, at a store not in the profile: delivery stays unknown.
        found({
          store: 'Shop C',
          title: 'Oats',
          url: null,
          price: 30,
          shipping: null,
          freeShipMin: 49,
        }),
        // Free with a membership the owner holds, as the notes say.
        found({
          store: 'Shop D',
          title: 'Oats',
          url: null,
          price: 31,
          shipping: null,
          freeShipWith: 'a Shop D Pass',
        }),
      ]),
    })
    const req = request({
      shopping: { ...NO_SHOPPING, stores: [shopB], memberships: ['Shop D Pass'] },
    })
    const out = await runHunt(req, f.ctx)
    expect(out.offers.map((o) => [o.store, o.shipping, o.shortOfFree])).toEqual([
      ['Shop B', usd(0), null],
      ['Shop B', usd(599), usd(300)],
      ['Shop C', null, usd(1900)],
      ['Shop D', usd(0), null],
    ])
  })

  it("prices the next order's delivery by the next order's own items: free once they clear the minimum", async () => {
    const usd = (minor: number) => ({ minor, currency: 'USD' })
    const store = {
      name: 'Shop B',
      shops: true,
      ordered: false,
      freeDeliveryMin: usd(4900),
      delivery: usd(495),
      pickup: false,
      right: 0,
      wrong: 0,
      beaten: 0,
    }
    const f = fakeContext({
      reply: searched,
      json: structured([
        found({
          price: 60,
          shipping: null,
          discounts: [
            disc({ layer: 'subscription_first', pct: 35, cap: 20, firstOrder: true }),
            disc({ layer: 'subscription_repeat', pct: 5 }),
          ],
        }),
      ]),
    })
    const req = request({ shopping: { ...NO_SHOPPING, stores: [store] } })
    const [offer] = (await runHunt(req, f.ctx)).offers
    if (offer === undefined) throw new Error('no offer')
    // The first order is $40.00 of items, under the $49.00 minimum: $4.95 delivery.
    expect(landed(offer)).toEqual(usd(4495))
    expect(offer.shortOfFree).toEqual(usd(900))
    // The next is $57.00 of items, over it: free delivery.
    expect(offer.repeat).toEqual(usd(5700))
  })

  it.each([
    ['says they never ordered there', false, 5000],
    ['has the store, not said', true, 7000],
  ])(
    'takes a first-order coupon off only when the profile says the owner is new there: it %s (#1161)',
    async (_w, ordered, end) => {
      const store = {
        name: 'Shop B',
        shops: true,
        ordered,
        freeDeliveryMin: null,
        delivery: null,
        pickup: false,
        right: 0,
        wrong: 0,
        beaten: 0,
      }
      const f = fakeContext({
        reply: searched,
        json: structured([
          found({
            coupon: 'FIRST35',
            price: 70,
            discounts: [
              disc({
                layer: 'subscription_first',
                label: 'FIRST35',
                pct: 35,
                cap: 20,
                firstOrder: true,
              }),
            ],
          }),
        ]),
      })
      const req = request({ shopping: { ...NO_SHOPPING, stores: [store] } })
      const [offer] = (await runHunt(req, f.ctx)).offers
      if (offer === undefined) throw new Error('no offer')
      expect(landed(offer)).toEqual({ minor: end, currency: 'USD' })
    },
  )

  it('drops avoided stores and finds the owner marked wrong', async () => {
    const f = fakeContext({
      reply: searched,
      json: structured([
        found(),
        found({ store: 'Shop C', title: 'Oats Tub', url: null }),
        found({ store: 'Shop D', title: 'Oats Bag', url: null }),
      ]),
    })
    const out = await runHunt(
      request({ avoid: ['shop-b.example'], wrong: ['shop c: oats tub'] }),
      f.ctx,
    )
    expect(out.offers.map((o) => o.store)).toEqual(['Shop D'])
    expect(f.asked[0]?.web?.blockedDomains).toEqual(['shop-b.example'])
  })

  it('keeps a search that was cut off, and says the hunt is partial (#1391)', async () => {
    let n = 0
    const f = fakeContext({
      reply: () => ({ ...searched(), ...(++n === 1 ? { stopReason: 'max_tokens' } : {}) }),
      json: structured([found()]),
    })
    const out = await runHunt(request(), f.ctx)
    expect(out.offers).toHaveLength(1)
    expect(out.summary).toBe(
      'Shop B has it for 4.99. This hunt is partial: the stores search was cut off.',
    )
  })

  it('fails when the first search hits the AI cap', async () => {
    const f = fakeContext({ capped: true, json: structured([]) })
    await expect(runHunt(request(), f.ctx)).rejects.toMatchObject({ code: 'ai_cap_reached' })
  })

  it('tries the structuring call once more when Claude was busy, so the searches are paid once (FR-4)', async () => {
    let tries = 0
    const answer = structured([found()])
    const f = fakeContext({
      reply: searched,
      json: () => {
        if (++tries === 1) throw new ActionError('ai_rate_limited', 'Try again shortly.', 429)
        return answer()
      },
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const hunting = runHunt(request(), f.ctx)
      await vi.advanceTimersByTimeAsync(STRUCTURE_RETRY_MS)
      const out = await hunting
      expect(tries).toBe(2)
      expect(f.asked.filter((r: AiRequest) => r.web !== undefined && !isCheck(r))).toHaveLength(3)
      expect(out.searches).toBe(9)
      expect(out.offers[0]).toMatchObject({ store: 'Shop B' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('lets a reply that did not parse go up at once, with no second try (FR-4)', async () => {
    let tries = 0
    const f = fakeContext({
      reply: searched,
      json: () => {
        tries++
        return { summary: 'no offers field' }
      },
    })
    await expect(runHunt(request(), f.ctx)).rejects.toThrow()
    expect(tries).toBe(1)
  })
})
