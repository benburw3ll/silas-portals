// A hunt knows what the owner pays and how often (#1162): deals.find links the item the owner buys
// that is the same product in any size, never another brand's, and takes its last price, size
// and store as the yardstick when Silas passes none. Synthetic items, fake AI.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { find, Hunt, items, results } from '../contract.ts'
import { dealsPlugin } from '../server/index.ts'
import { formatMoney } from '../server/money.ts'
import { notePurchase } from '../server/staples.ts'
import type { HuntOutcome } from '../server/types.ts'

const NOW = new Date('2026-03-04T10:00:00.000Z')
const DAY = 86_400_000
const usd = (minor: number) => ({ minor, currency: 'USD' })

const outcome: HuntOutcome = {
  summary: 'Store B has the big bag for less per pound.',
  offers: [
    {
      kind: 'bulk',
      title: 'Example Kibble, 15 lb Bag',
      store: 'Store B',
      url: 'https://store-b.example/p/kibble',
      price: usd(6600),
      shipping: usd(0),
      coupon: null,
      couponMinor: null,
      size: '15 lb',
      quality: 'same',
      why: 'The same kibble in a bigger bag.',
      confidence: 90,
    },
  ],
  product: null,
  searches: 3,
  costUsd: 0.01,
  checks: { coupons: true, pages: 0 },
}

describe('what the owner pays, for a hunt', () => {
  it('links the same product in another size, never another brand, and takes its price', async () => {
    const plugin = dealsPlugin({
      runHunt: () => Promise.resolve(outcome),
      fitsHunt: () => Promise.resolve({ ok: true }),
    })
    const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    const bought = (name: string, store: string, minor: number, daysAgo: number) =>
      notePurchase(
        {
          name,
          store,
          price: usd(minor),
          boughtAt: new Date(NOW.getTime() - daysAgo * DAY).toISOString(),
          source: 'receipt',
        },
        fake.ctx,
      )
    // Saved before sizes were read off titles: no size yet.
    await bought('Example Kibble Adult Dog Food, Chicken, 5 lb Bag', 'Store A', 2500, 40)
    const kibble = await bought(
      'Example Kibble Adult Dog Food, Chicken, 5 lb Bag',
      'Store A',
      2500,
      20,
    )
    const other = await bought(
      'Zorbo Kibble Adult Dog Food, Chicken, 5 lb Bag',
      'Store C',
      1999,
      10,
    )

    const action = (contract: unknown) => {
      const found = plugin.actions.find((a) => a.contract === contract)
      if (found === undefined) throw new Error('no such action')
      return found
    }
    const hunt = async (query: string) =>
      Hunt.parse(
        ((await action(find).run(find.input.parse({ query }), fake.ctx)) as { hunt: unknown }).hunt,
      )

    const ours = await hunt('Example Kibble 15 lb')
    expect(ours.itemId).toBe(kibble.id)
    expect(ours.baseline).toEqual({ price: usd(2500), store: 'Store A', size: '5 lb' })
    // Another brand's words find its own item, and a brand the owner never bought finds none.
    expect((await hunt('Zorbo Kibble 15 lb')).itemId).toBe(other.id)
    expect(await hunt('Nubbin Kibble Adult Dog Food 15 lb')).toMatchObject({
      itemId: null,
      baseline: { price: null },
    })

    const job = plugin.jobs.find((j) => j.name === 'deals.runHunts')
    await job?.run(fake.job)
    const done = results.output.parse(await action(results).run({ huntId: ours.id }, fake.ctx)).hunt
    // Per pound against the 5 lb bag, and a year of bags every 20 days.
    expect(done?.best).toMatchObject({ savings: usd(300), savingsPct: 12, yearly: usd(5475) })
    // The stored answer has it too, worked out when the hunt was saved.
    expect(done?.answer.find((l) => l.kind === 'compare')?.text).toContain(
      `about ${formatMoney(usd(5475))} a year`,
    )
  })

  it('with watch and a price, watches the item the owner buys, and adds none', async () => {
    const plugin = dealsPlugin({
      runHunt: () => Promise.resolve(outcome),
      fitsHunt: () => Promise.resolve({ ok: true }),
    })
    const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    const kibble = await notePurchase(
      {
        name: 'Example Kibble Adult Dog Food, Chicken, 5 lb Bag',
        store: 'Store A',
        price: usd(2500),
        boughtAt: new Date(NOW.getTime() - 20 * DAY).toISOString(),
        source: 'receipt',
      },
      fake.ctx,
    )
    const run = async (contract: unknown, input: unknown) => {
      const found = plugin.actions.find((a) => a.contract === contract)
      if (found === undefined) throw new Error('no such action')
      return await found.run(input, fake.ctx)
    }
    const got = (await run(
      find,
      find.input.parse({ query: 'Example Kibble 15 lb', paid: 60, watch: true }),
    )) as { hunt: unknown }
    const hunt = Hunt.parse(got.hunt)
    expect(hunt.itemId).toBe(kibble.id)
    // The price given is the hunt's yardstick, not the 5 lb bag's own last price.
    expect(hunt.baseline.price).toEqual(usd(6000))
    const list = items.output.parse(await run(items, items.input.parse({}))).items
    expect(list.map((i) => [i.id, i.watch, i.lastPrice])).toEqual([[kibble.id, true, usd(2500)]])
  })
})
