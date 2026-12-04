// The cart math and the one button (#1170): synthetic items and prices, a fake clock, and a fake
// ctx.call for the Amazon portal. The web hunt is a stand-in.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { basket, find, Hunt, results, watch } from '../contract.ts'
import { found } from '../server/alerts.ts'
import { addToBasket } from '../server/cart.ts'
import { dealsPlugin } from '../server/index.ts'
import { notePurchase } from '../server/staples.ts'
import type { HuntOutcome, OfferDraft } from '../server/types.ts'

const NOW = new Date('2026-03-04T10:00:00.000Z')
const usd = (minor: number) => ({ minor, currency: 'USD' })
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString()

const draft = (over: Partial<OfferDraft>): OfferDraft => ({
  kind: 'same',
  title: 'Example Kibble 5 lb Bag',
  store: 'Store B',
  url: 'https://store-b.example/p/kibble',
  price: usd(4300),
  shipping: usd(599),
  coupon: null,
  couponMinor: null,
  size: '5 lb',
  quality: 'same',
  why: 'The same kibble.',
  confidence: 90,
  checkedAt: NOW.toISOString(),
  ...over,
})

function setup(offer: OfferDraft) {
  const outcome: HuntOutcome = {
    summary: 'Found it.',
    offers: [offer],
    product: null,
    searches: 6,
    costUsd: 0.05,
    checks: { coupons: true, pages: 1 },
  }
  const plugin = dealsPlugin({
    runHunt: () => Promise.resolve(outcome),
    fitsHunt: () => Promise.resolve({ ok: true }),
  })
  const fake = fakeContext({
    now: NOW,
    db: testDb(plugin.migrations),
    calls: { 'amazon.basketAdd': () => ({ added: 1 }) },
  })
  const run = async (contract: unknown, input: unknown): Promise<Record<string, unknown>> => {
    const a = plugin.actions.find((x) => x.contract === contract)
    if (a === undefined) throw new Error('no such action')
    return (await a.run(input, fake.ctx)) as Record<string, unknown>
  }
  const hunt = async (input: unknown) => {
    const queued = Hunt.parse((await run(find, find.input.parse(input))).hunt)
    await plugin.jobs.find((j) => j.name === 'deals.runHunts')?.run(fake.job)
    const done = results.output.parse(await run(results, { huntId: queued.id })).hunt
    if (done === null) throw new Error('the hunt is gone')
    return done
  }
  return { fake, run, hunt }
}

describe('the cart math and the one button', () => {
  it('names the due item that clears the minimum and the order total, and opens a non-Amazon find', async () => {
    const { fake, run, hunt } = setup(draft({ shortOfFree: usd(600) }))
    // Bought at Store B every 30 days, last 20 days ago: due in 10.
    for (const ago of [50, 20]) {
      await notePurchase(
        {
          name: 'Example Dog Treats',
          store: 'Store B',
          price: usd(900),
          boughtAt: daysAgo(ago),
          source: 'receipt',
        },
        fake.ctx,
      )
    }
    const done = await hunt({
      query: 'Example Kibble 5 lb',
      paid: 50,
      currency: 'USD',
      size: '5 lb',
    })
    expect(done.cart).toEqual({
      store: 'Store B',
      short: usd(600),
      add: [{ name: 'Example Dog Treats', price: usd(900), dueInDays: 10 }],
      total: usd(5200),
      saves: usd(599),
    })
    expect(done.act).toEqual({
      kind: 'open',
      label: 'Open Store B',
      offerId: done.offers[0]?.id,
      url: 'https://store-b.example/p/kibble',
    })
    // The body's Watch it ties the hunt to the item.
    await run(watch, watch.input.parse({ name: 'Example Kibble 5 lb', huntId: done.id }))
    const linked = results.output.parse(await run(results, { huntId: done.id })).hunt
    expect(linked?.itemId).not.toBeNull()
  })

  it("puts an Amazon find in the Amazon basket only on the owner's press", async () => {
    const { fake, run, hunt } = setup(
      draft({
        store: 'Amazon',
        url: 'https://www.amazon.com/dp/B0EXAMPLE2',
        shipping: usd(0),
        signedIn: true,
      }),
    )
    const done = await hunt({ query: 'Example Kibble 5 lb' })
    expect(done.act).toMatchObject({ kind: 'amazon_basket', label: 'Add to Amazon basket' })
    expect(fake.called.filter((c) => c.name === 'amazon.basketAdd')).toEqual([])

    const answer = await found.onButton({ key: done.id, button: 'basket' }, fake.ctx)
    expect(answer.text).toContain('Added to your Amazon basket')
    expect(await run(basket, { huntId: done.id })).toMatchObject({ added: true })
    expect(fake.called.filter((c) => c.name === 'amazon.basketAdd')).toEqual([
      { name: 'amazon.basketAdd', input: { items: [{ query: 'B0EXAMPLE2', quantity: 1 }] } },
      { name: 'amazon.basketAdd', input: { items: [{ query: 'B0EXAMPLE2', quantity: 1 }] } },
    ])
  })

  it('opens a find a web page calls Amazon, and never puts it in the basket', async () => {
    const { fake, run, hunt } = setup(
      draft({ store: 'Amazon', url: 'https://www.amazon.com/dp/B0EXAMPLE3', shipping: usd(0) }),
    )
    const done = await hunt({ query: 'Example Kibble 5 lb' })
    expect(done.act).toMatchObject({ kind: 'open', url: 'https://www.amazon.com/dp/B0EXAMPLE3' })
    expect(await run(basket, { huntId: done.id })).toMatchObject({ added: false })
    // Even a stored act that says basket adds nothing for a find that isn't the owner's own read.
    const forged = {
      ...done,
      act: {
        kind: 'amazon_basket' as const,
        label: 'Add to Amazon basket',
        offerId: done.offers[0]?.id ?? '',
        url: null,
      },
    }
    expect(await addToBasket(forged, fake.ctx)).toMatchObject({ added: false })
    expect(fake.called.filter((c) => c.name === 'amazon.basketAdd')).toEqual([])
  })
})
