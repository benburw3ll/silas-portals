// Buy now or wait (#1168): arithmetic on the item's stored prices, with a fake clock and
// synthetic prices only. The web hunt is a stand-in.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { find, Hunt, results, type Offer } from '../contract.ts'
import { dealsPlugin } from '../server/index.ts'
import { purchases } from '../server/schema.ts'
import { notePurchase } from '../server/staples.ts'
import { timingOf, todayOf, type PricePoint } from '../server/timing.ts'
import type { HuntOutcome } from '../server/types.ts'
import { OFFER_EXTRAS } from './defaults.ts'

const NOW = new Date('2026-03-04T10:00:00.000Z')
const usd = (minor: number) => ({ minor, currency: 'USD' })
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString()
const NAME = 'Example Kibble Adult Dog Food, 5 lb Bag'

const web = (minor: number): HuntOutcome => ({
  summary: 'Store B has it for less.',
  offers: [
    {
      kind: 'same',
      title: 'Example Kibble 5 lb Bag',
      store: 'Store B',
      url: 'https://store-b.example/p/kibble',
      price: usd(minor),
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
  searches: 6,
  costUsd: 0.05,
  checks: { coupons: true, pages: 1 },
})

describe('buy now or wait', () => {
  it("says buy now when today's price is its lowest in 90 days, never from Amazon's orders", async () => {
    const plugin = dealsPlugin({
      runHunt: () => Promise.resolve(web(2499)),
      fitsHunt: () => Promise.resolve({ ok: true }),
    })
    const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    let itemId = ''
    for (const [ago, minor] of [
      [60, 2999],
      [30, 2899],
    ] as const) {
      const item = await notePurchase(
        {
          name: NAME,
          size: '5 lb',
          store: 'Store A',
          price: usd(minor),
          boughtAt: daysAgo(ago),
          source: 'receipt',
        },
        fake.ctx,
      )
      itemId = item.id
    }
    // An order line the retired Amazon portal noted, below today's price: kept, never read
    // (ADR-0091), so it changes nothing.
    await fake.ctx.db.insert(purchases).values({
      id: 'amazon-line',
      itemId,
      store: 'Amazon',
      priceMinor: 1999,
      currency: 'USD',
      quantity: 1,
      size: '5 lb',
      boughtAt: daysAgo(10),
      day: daysAgo(10).slice(0, 10),
      source: 'amazon',
      createdAt: daysAgo(10),
      updatedAt: daysAgo(10),
    })
    const run = async (contract: unknown, input: unknown) => {
      const a = plugin.actions.find((x) => x.contract === contract)
      if (a === undefined) throw new Error('no such action')
      return (await a.run(input, fake.ctx)) as { hunt: unknown }
    }
    const queued = Hunt.parse(
      (await run(find, find.input.parse({ query: 'Example Kibble 5 lb' }))).hunt,
    )
    await plugin.jobs.find((j) => j.name === 'deals.runHunts')?.run(fake.job)
    const { hunt } = results.output.parse(await run(results, { huntId: queued.id }))
    expect(hunt?.timing).toEqual({ verdict: 'buy_now', fact: 'lowest in 60 days' })
  })

  it('says wait with the percent when well above its range, and nothing with under three prices', () => {
    const paid = (day: string, minor: number): PricePoint => ({
      day,
      price: usd(minor),
      size: '5 lb',
      from: 'paid',
      group: null,
    })
    const history = [paid('2026-01-10', 2500), paid('2026-02-10', 2500)]
    expect(timingOf(history, { price: usd(2800), size: '5 lb' }, '2026-03-04', [])).toEqual({
      verdict: 'wait',
      fact: '12% over what you paid',
    })
    expect(
      timingOf(history.slice(1), { price: usd(2800), size: '5 lb' }, '2026-03-04', []),
    ).toBeNull()
  })

  it('never counts a second-hand find as a price, earlier or today (#1431)', async () => {
    const outcomes = [web(5500), web(9700)]
    const used = outcomes[0]?.offers[0]
    if (used !== undefined) used.condition = 'used'
    const plugin = dealsPlugin({
      runHunt: () => Promise.resolve(outcomes.shift() ?? web(9700)),
      fitsHunt: () => Promise.resolve({ ok: true }),
    })
    const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    await notePurchase(
      {
        name: NAME,
        size: '5 lb',
        store: 'Store A',
        price: usd(10000),
        boughtAt: daysAgo(30),
        source: 'receipt',
      },
      fake.ctx,
    )
    const run = async (contract: unknown, input: unknown) => {
      const a = plugin.actions.find((x) => x.contract === contract)
      if (a === undefined) throw new Error('no such action')
      return (await a.run(input, fake.ctx)) as { hunt: unknown }
    }
    const hunt = async () => {
      const queued = Hunt.parse(
        (await run(find, find.input.parse({ query: 'Example Kibble 5 lb' }))).hunt,
      )
      await plugin.jobs.find((j) => j.name === 'deals.runHunts')?.run(fake.job)
      return results.output.parse(await run(results, { huntId: queued.id })).hunt
    }
    // An earlier hunt's only find was a used one at 55.00: not a price of the new item.
    await hunt()
    // Today's new 97.00 against what was paid alone: two prices, so nothing is said.
    expect((await hunt())?.timing).toBeNull()

    const offer = (condition: 'new' | 'used') => ({
      ...OFFER_EXTRAS,
      id: condition,
      kind: 'same' as const,
      quality: 'same' as const,
      landedKnown: true,
      condition,
    })
    expect(todayOf([offer('used'), offer('new')] as Offer[])?.id).toBe('new')
  })
})
