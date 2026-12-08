// The cart math and the one button (#1170): synthetic items and prices, and a fake clock. The web
// hunt is a stand-in. The button only opens a page: its Amazon basket went with Amazon (ADR-0091).
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { find, Hunt, results, watch } from '../contract.ts'
import { found } from '../server/alerts.ts'
import { dealsPlugin } from '../server/index.ts'
import { hunts } from '../server/schema.ts'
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
  const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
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
  it("names the due item that clears the minimum and the order total, and opens the find's page", async () => {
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

  it('opens a find on Amazon like any store, and an old hunt keeps no basket or Amazon line', async () => {
    const { fake, run, hunt } = setup(
      draft({ store: 'Amazon', url: 'https://www.amazon.com/dp/B0EXAMPLE3', shipping: usd(0) }),
    )
    const done = await hunt({ query: 'Example Kibble 5 lb' })
    expect(done.act).toMatchObject({ kind: 'open', url: 'https://www.amazon.com/dp/B0EXAMPLE3' })
    expect(done.answer.map((l) => l.text).join('\n')).not.toMatch(/amazon price/i)
    expect(fake.called).toEqual([])

    // A hunt saved before ADR-0091, with its basket button and its line about the Amazon page.
    await fake.ctx.db
      .update(hunts)
      .set({
        act: { kind: 'amazon_basket', label: 'Add to Amazon basket', offerId: 'o1', url: null },
        answer: [
          { kind: 'winner', text: 'Best: Amazon, $43.00 for 5 lb', tone: 'good' },
          {
            kind: 'checked',
            text: "Coupons searched, your Amazon price wasn't read (the Amazon portal is off, signed out or has no browser linked)",
            tone: 'warn',
          },
        ],
        amazonRead: 'unread',
      })
      .where(eq(hunts.id, done.id))
    const old = results.output.parse(await run(results, { huntId: done.id })).hunt
    expect(old?.act).toBeNull()
    expect(old?.answer).toEqual([
      { kind: 'winner', text: 'Best: Amazon, $43.00 for 5 lb', tone: 'good' },
      { kind: 'checked', text: 'Coupons searched', tone: 'plain' },
    ])
    // Its message's old basket button only shows the results again.
    const pressed = await found.onButton({ key: done.id, button: 'basket' }, fake.ctx)
    expect(pressed.text).not.toMatch(/basket/i)
    expect(fake.called).toEqual([])
  })
})
