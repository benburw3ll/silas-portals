// The stack (#1187): which of an offer's discounts come off for the owner's order, by the store's
// rules and their profile, the prices today, after money comes back and on the next order, and
// how an offer keeps its discounts. Synthetic offers and stores, no AI.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { rankOffers } from '../server/money.ts'
import { offers } from '../server/schema.ts'
import {
  stackOffer,
  type DiscountRead,
  type StackOffer,
  type StackProfile,
} from '../server/stack.ts'
import { getHunt, queueHunt, saveHunt } from '../server/store.ts'

const NOW = new Date('2026-03-04T10:00:00.000Z')
const usd = (minor: number) => ({ minor, currency: 'USD' })
const migrations = new URL('../migrations/', import.meta.url)

const discount = (over: Partial<DiscountRead>): DiscountRead => ({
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

const NEW_THERE: StackProfile = { newHere: true, orderedHere: false, day: '2026-03-04' }
const ORDERED_THERE: StackProfile = { newHere: false, orderedHere: true, day: '2026-03-04' }

const offer = (store: string, minor: number, discounts: DiscountRead[]): StackOffer => ({
  store,
  price: usd(minor),
  shipping: null,
  priceIncludes: false,
  discounts,
})

/** A $70 bag at a store whose rules are known: a first autoship, a mailed coupon and cashback. */
const bag = offer('Amazon', 7000, [
  discount({
    layer: 'subscription_first',
    label: '35% off a first autoship',
    pct: 35,
    cap: usd(2000),
    firstOrder: true,
  }),
  discount({ layer: 'manufacturer', label: '$5 by mail', amount: usd(500), when: 'mailed' }),
  discount({ layer: 'cashback_portal', label: '2% cashback', pct: 2, when: 'after_purchase' }),
])

describe('stackOffer', () => {
  it('adds up a capped first-order discount, cashback and a mailed coupon, and drops the first-order one where the owner has ordered', () => {
    const fresh = stackOffer(bag, NEW_THERE, 7000)
    expect(fresh).toMatchObject({ today: usd(5000), after: usd(4400), repeat: usd(7000) })
    expect(fresh.discounts.map((d) => [d.layer, d.applies, d.off?.minor ?? null])).toEqual([
      ['subscription_first', true, 2000],
      ['manufacturer', true, 500],
      // 2% of what checkout charged.
      ['cashback_portal', true, 100],
    ])

    const known = stackOffer(bag, ORDERED_THERE, 7000)
    expect(known).toMatchObject({ today: usd(7000), after: usd(6360), repeat: null })
    expect(known.discounts[0]).toMatchObject({
      applies: false,
      why: 'you have ordered there before',
    })
  })

  it("takes one store discount where the store's rules aren't known, plus cashback, and says why not the others", () => {
    const s = stackOffer(
      offer('Shop Q', 4000, [
        discount({ layer: 'sale', label: '10% off this week', pct: 10 }),
        discount({ label: 'SAVE5', amount: usd(500) }),
        discount({ layer: 'manufacturer', label: '$1 off', amount: usd(100) }),
        discount({
          layer: 'cashback_portal',
          label: '2% cashback',
          pct: 2,
          when: 'after_purchase',
        }),
      ]),
      NEW_THERE,
      4000,
    )
    expect(s).toMatchObject({ today: usd(3500), after: usd(3430), repeat: null })
    expect(s.discounts.map((d) => [d.label, d.applies])).toEqual([
      ['10% off this week', false],
      ['SAVE5', true],
      ['$1 off', false],
      ['2% cashback', true],
    ])
    expect(s.discounts[0]?.why).toBe(
      "only one store discount counts where the rules aren't known: SAVE5 saves more",
    )
    expect(s.discounts[2]?.why).toMatch(/^only cashback comes on top/)
  })

  it('takes cashback off what checkout charged, after a store card listed later comes off', () => {
    const cart = offer('Target', 10000, [
      discount({ layer: 'sale', label: '10% off', pct: 10 }),
      discount({
        layer: 'cashback_portal',
        label: '10% cashback',
        pct: 10,
        when: 'after_purchase',
      }),
      discount({ layer: 'card_or_membership', label: '5% with the store card', pct: 5 }),
    ])
    const got = stackOffer(cart, ORDERED_THERE, 10000)
    // $100 less 10%, less 5% of that: $85.50 at checkout; 10% of $85.50 back.
    expect(got).toMatchObject({ today: usd(8550), after: usd(7695) })
    expect(got.discounts.map((d) => [d.layer, d.off?.minor ?? null])).toEqual([
      ['sale', 1000],
      ['cashback_portal', 855],
      ['card_or_membership', 450],
    ])
  })

  it('shows a code whose minimum the order misses as needing more, and takes nothing off', () => {
    const s = stackOffer(
      offer('Shop Q', 3200, [
        discount({ label: '$20 off $49', amount: usd(2000), minOrder: usd(4900) }),
      ]),
      NEW_THERE,
      3200,
    )
    expect(s.today).toEqual(usd(3200))
    expect(s.discounts[0]).toMatchObject({ applies: false, off: null, needs: usd(1700) })
    expect(s.discounts[0]?.why).toMatch(/^needs .*17[.,]00.* more$/)
  })
})

describe("an offer's discounts in the tables", () => {
  it('keeps them with both prices, and an offer saved before them reads with its one coupon', async () => {
    const { ctx } = fakeContext({ now: NOW, db: testDb(migrations) })
    const at = NOW.toISOString()
    const hunt = await queueHunt(
      {
        query: 'Example Kibble 15 lb',
        baseline: { price: null, store: null, size: null },
        depth: 'quick',
        generics: true,
        askedVia: 'widget',
      },
      ctx,
    )
    const stacked = stackOffer(bag, NEW_THERE, 7000)
    const ranked = rankOffers(
      hunt.id,
      hunt.baseline,
      [
        {
          kind: 'same',
          title: 'Example Kibble 15 lb',
          store: 'Amazon',
          url: null,
          price: usd(7000),
          shipping: null,
          coupon: '35% off a first autoship',
          couponMinor: 2000,
          size: '15 lb',
          quality: 'same',
          why: 'The same kibble.',
          confidence: 80,
          discounts: stacked.discounts,
          after: stacked.after,
          repeat: stacked.repeat,
        },
      ],
      at,
      () => 'offer-new',
    )
    const found = { summary: 'Found.', searches: 3, costUsd: 0.01, offers: ranked }
    // Saved twice: the second replaces the first's discounts.
    const checks = { coupons: true, pages: 0, leftOut: 0 } as const
    await saveHunt(hunt.id, { ...found, checks }, ctx)
    await saveHunt(hunt.id, { ...found, checks }, ctx)
    // An offer as a hunt saved it before #1187: one coupon text, nothing stacked.
    await ctx.db.insert(offers).values({
      id: 'offer-old',
      huntId: hunt.id,
      kind: 'coupon',
      title: 'Example Kibble 15 lb',
      store: 'Shop Q',
      url: null,
      priceMinor: 6800,
      currency: 'USD',
      shippingMinor: null,
      coupon: 'SAVE5 at checkout',
      landedMinor: 6300,
      size: '15 lb',
      quality: 'same',
      why: 'A coupon.',
      confidence: 70,
      rank: 1,
      seenAt: at,
      createdAt: at,
      updatedAt: at,
    })

    const read = await getHunt(hunt.id, ctx)
    const [saved, old] = read?.offers ?? []
    expect(saved).toMatchObject({ landed: usd(5000), after: usd(4400), repeat: usd(7000) })
    expect(saved?.discounts).toEqual(stacked.discounts)
    expect(old).toMatchObject({
      id: 'offer-old',
      coupon: 'SAVE5 at checkout',
      landed: usd(6300),
      discounts: [],
      after: null,
      repeat: null,
    })
  })
})
