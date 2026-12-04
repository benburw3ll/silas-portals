// The owner's own Amazon price (#1163): a hunt they asked for, for something they buy on Amazon,
// reads its page once through amazon.product (fake ctx.call), and runs on without it when Amazon
// refuses. Synthetic products and prices; the web hunt is a stand-in.
import { ActionError } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { find, Hunt, results } from '../contract.ts'
import { AMAZON_UNREAD } from '../server/answer.ts'
import { dealsPlugin } from '../server/index.ts'
import { notePurchase } from '../server/staples.ts'
import type { HuntOutcome } from '../server/types.ts'

const NOW = new Date('2026-03-04T10:00:00.000Z')
const usd = (minor: number) => ({ minor, currency: 'USD' })
const ASIN = 'B0EXAMPLE1'

const web: HuntOutcome = {
  summary: 'Store B has it for less.',
  offers: [
    {
      kind: 'same',
      title: 'Example Kibble 5 lb Bag',
      store: 'Store B',
      url: 'https://store-b.example/p/kibble',
      price: usd(2799),
      shipping: usd(0),
      coupon: null,
      couponMinor: null,
      size: '5 lb',
      quality: 'same',
      why: 'The same kibble.',
      confidence: 90,
    },
  ],
  product: null,
  searches: 9,
  costUsd: 0.05,
  checks: { coupons: true, pages: 1 },
}

const page = {
  asin: ASIN,
  url: `https://www.amazon.com/dp/${ASIN}`,
  name: 'Example Kibble Adult Dog Food, 5 lb Bag',
  about: [],
  brand: 'Example',
  price: usd(2899),
  listPrice: null,
  deal: null,
  rating: 4.6,
  ratings: 1200,
  delivery: 'FREE delivery Tuesday',
  inStock: true,
  coupon: { text: 'Apply $3.00 coupon', amount: usd(300), pct: null },
  subscribe: null,
  sizes: [],
}

async function huntWith(product: (input: unknown) => unknown, tries = 1) {
  let tried = 0
  const plugin = dealsPlugin({
    // Every try but the last fails, as a web hunt can.
    runHunt: () =>
      ++tried < tries
        ? Promise.reject(new ActionError('ai_unavailable', 'Claude is unavailable.'))
        : Promise.resolve(web),
    fitsHunt: () => Promise.resolve({ ok: true }),
  })
  const fake = fakeContext({
    now: NOW,
    db: testDb(plugin.migrations),
    calls: { 'amazon.product': product },
  })
  await notePurchase(
    {
      name: 'Example Kibble Adult Dog Food, 5 lb Bag',
      asin: ASIN,
      store: 'Amazon',
      price: usd(2999),
      boughtAt: '2026-02-20T10:00:00.000Z',
      source: 'amazon',
    },
    fake.ctx,
  )
  const action = (contract: unknown) => {
    const a = plugin.actions.find((x) => x.contract === contract)
    if (a === undefined) throw new Error('no such action')
    return a
  }
  const queued = Hunt.parse(
    (
      (await action(find).run(find.input.parse({ query: 'Example Kibble 5 lb' }), fake.ctx)) as {
        hunt: unknown
      }
    ).hunt,
  )
  for (let i = 0; i < tries; i++) {
    await plugin.jobs.find((j) => j.name === 'deals.runHunts')?.run(fake.job)
  }
  const done = results.output.parse(await action(results).run({ huntId: queued.id }, fake.ctx))
  return { fake, hunt: done.hunt }
}

describe("the owner's own Amazon price", () => {
  it('reads the item’s page once and keeps the signed-in offer with its coupon off the landed price', async () => {
    const { fake, hunt } = await huntWith(() => ({ products: [page], note: null }))
    expect(fake.called.filter((c) => c.name === 'amazon.product')).toEqual([
      { name: 'amazon.product', input: { asins: [ASIN] } },
    ])
    expect(hunt?.checks.amazon).toBe('read')
    const amazon = hunt?.offers.find((o) => o.store === 'Amazon')
    expect(amazon).toMatchObject({
      signedIn: true,
      checkedAt: NOW.toISOString(),
      price: usd(2899),
      landed: usd(2599),
      landedKnown: true,
    })
    expect(amazon?.discounts[0]).toMatchObject({
      layer: 'store_code',
      applies: true,
      off: usd(300),
    })
  })

  it('reads Amazon once when the hunt is tried again, and keeps what that read gave', async () => {
    const { fake, hunt } = await huntWith(() => ({ products: [page], note: null }), 2)
    expect(fake.called.filter((c) => c.name === 'amazon.product')).toHaveLength(1)
    expect(hunt).toMatchObject({ status: 'done', checks: { amazon: 'read' } })
    expect(hunt?.offers.find((o) => o.store === 'Amazon')).toMatchObject({
      signedIn: true,
      landed: usd(2599),
    })
  })

  it("runs on when Amazon refuses, and says Amazon wasn't read", async () => {
    const { fake, hunt } = await huntWith(() => {
      throw new Error('the Amazon portal is off')
    })
    expect(hunt).toMatchObject({ status: 'done', checks: { amazon: 'unread' } })
    expect(hunt?.offers.map((o) => o.store)).toEqual(['Store B'])
    expect(fake.raised.at(-1)?.message.text).toContain(AMAZON_UNREAD)
  })
})
