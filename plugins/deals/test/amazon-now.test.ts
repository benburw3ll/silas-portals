// Amazon's price now (#1020): amazon.priceMoved sets it on the matching item and queues no hunt,
// a watched item's next hunt measures against a price that rose, the day's drops go in one
// message whose button alone adds to the Amazon cart, and deals.compare prefers a price seen in
// the last 7 days. Fake clock, fake AI and synthetic items only.
import { fakeContext, fakeEvent } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { compare, items as itemsAction } from '../contract.ts'
import { amazonDrop, notePriceMoved, SETTLE_MS, tellAmazonDrops } from '../server/amazon-now.ts'
import { dealsPlugin } from '../server/index.ts'
import { baselineNow, sweep } from '../server/jobs.ts'
import { hunts } from '../server/schema.ts'
import { getItem, notePurchase, setWatch } from '../server/staples.ts'

const T0 = new Date('2026-04-02T07:20:00.000Z')
const usd = (minor: number) => ({ minor, currency: 'USD' })
const plugin = dealsPlugin({
  runHunt: () =>
    Promise.resolve({
      summary: 'None.',
      offers: [],
      product: null,
      searches: 1,
      costUsd: 0,
      checks: { coupons: true, pages: 0 },
    }),
  fitsHunt: () => Promise.resolve({ ok: true }),
})
const run = async (
  contract: unknown,
  input: unknown,
  ctx: Parameters<typeof notePriceMoved>[1],
) => {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error('no such action')
  return found.run(input, ctx)
}

const moved = (asin: string, nowMinor: number, pct: number, at = T0) =>
  fakeEvent('amazon.priceMoved', {
    asin,
    wasMinor: 249,
    nowMinor,
    currency: 'USD',
    pct,
    direction: pct < 0 ? 'down' : 'up',
    at: at.toISOString(),
  })

/** Two things bought on Amazon, one of them watched. */
const home = async (now = T0, calls: Record<string, (input: unknown) => unknown> = {}) => {
  const db = testDb(plugin.migrations)
  const fake = fakeContext({ now, db, calls })
  const bought = (name: string, asin: string, minor: number) =>
    notePurchase(
      {
        name,
        asin,
        store: 'Amazon',
        price: usd(minor),
        quantity: 1,
        boughtAt: '2026-03-01T15:00:00.000Z',
        source: 'amazon',
        ref: `111-0000001-0000001:${asin}`,
      },
      fake.ctx,
    )
  const oat = await bought('Example Oat Drink 1 L', 'B0EXAMPLE1', 249)
  const soap = await bought('Example Dish Soap', 'B0EXAMPLE3', 400)
  return { fake, db, oat, soap }
}

describe('amazon.priceMoved', () => {
  it("sets Amazon's price now on the matching item, and queues no hunt", async () => {
    const { fake, oat } = await home()
    expect(await notePriceMoved(moved('B0EXAMPLE1', 219, -12), fake.ctx)).toBe(1)
    expect((await getItem(oat.id, fake.ctx))?.amazonNow).toEqual({
      price: usd(219),
      seenAt: T0.toISOString(),
      pct: -12,
    })
    expect(await fake.ctx.db.select().from(hunts)).toEqual([])
    expect(fake.emitted.map((e) => e.topic)).toContain('deals.updated')
    const listed = itemsAction.output.parse(await run(itemsAction, {}, fake.ctx))
    expect(listed.items.find((i) => i.id === oat.id)?.amazonNow?.pct).toBe(-12)
  })

  it("takes a risen Amazon price as a watched item's next baseline", async () => {
    const { fake } = await home()
    await setWatch(
      'Example Oat Drink 1 L',
      { price: usd(249), store: 'Amazon', size: null, watch: true },
      fake.ctx,
    )
    await notePriceMoved(moved('B0EXAMPLE1', 299, 20), fake.ctx)
    const item = (await run(itemsAction, {}, fake.ctx)) as {
      items: Parameters<typeof baselineNow>[0][]
    }
    const oat = item.items.find((i) => i.name === 'Example Oat Drink 1 L')
    expect(oat === undefined ? null : baselineNow(oat)).toEqual({
      price: usd(299),
      store: 'Amazon',
    })
    await sweep(fake.ctx)
    const queued = await fake.ctx.db.select().from(hunts)
    expect(queued).toHaveLength(1)
    expect([queued[0]?.baselinePriceMinor, queued[0]?.baselineStore]).toEqual([299, 'Amazon'])
  })
})

describe('deals.amazonDrop', () => {
  it('ships off; turned on, two drops in a day make one message, and only its button adds', async () => {
    expect(amazonDrop.defaultOn).toBe(false)
    const { fake } = await home()
    await notePriceMoved(moved('B0EXAMPLE1', 219, -12), fake.ctx)
    await notePriceMoved(moved('B0EXAMPLE3', 340, -15), fake.ctx)
    // Not before the day's moves settled.
    expect(await tellAmazonDrops(fake.ctx)).toBe(false)
    const later = fakeContext({
      now: new Date(T0.getTime() + SETTLE_MS),
      db: fake.ctx.db,
      calls: { 'amazon.basketAdd': () => ({}) },
    })
    expect(await tellAmazonDrops(later.ctx)).toBe(true)
    expect(await tellAmazonDrops(later.ctx)).toBe(false)
    expect(later.raised).toHaveLength(1)
    expect(later.raised[0]?.message.text).toContain(
      'Example Oat Drink 1 L is 12% cheaper on Amazon today',
    )
    expect(later.raised[0]?.message.text).toContain(
      'Example Dish Soap is 15% cheaper on Amazon today',
    )
    // Nothing went in a cart until the press.
    expect(later.called).toEqual([])
    const answer = await amazonDrop.onButton({ key: '2026-04-02', button: 'add' }, later.ctx)
    expect(answer.text).toBe('Added 2 to the Amazon cart: confirm it there.')
    expect(later.called).toEqual([
      {
        name: 'amazon.basketAdd',
        input: {
          items: [
            { query: 'B0EXAMPLE1', quantity: 1 },
            { query: 'B0EXAMPLE3', quantity: 1 },
          ],
        },
      },
    ])
  })
})

describe('deals.compare and Amazon', () => {
  it('prefers a price seen in the last 7 days, and says its source', async () => {
    const usual = (seenAt: string) => ({
      'amazon.usual': () => ({
        products: [
          {
            asin: 'B0EXAMPLE1',
            name: 'Example Oat Drink 1 L',
            times: 2,
            units: 2,
            lastAt: '2026-03-01T15:00:00.000Z',
            lastPrice: usd(249),
            url: 'https://example.test/amazon/oat',
            priceNow: { minor: 219, currency: 'USD', seenAt },
          },
        ],
      }),
    })
    const db = testDb(plugin.migrations)
    const fresh = fakeContext({ now: T0, db, calls: usual('2026-03-30T07:20:00.000Z') })
    const out = compare.output.parse(
      await run(compare, { items: [{ name: 'Example Oat Drink 1 L', quantity: 1 }] }, fresh.ctx),
    )
    expect(out.items[0]?.cheapest).toMatchObject({ landed: usd(219), source: 'amazon-now' })
    const stale = fakeContext({ now: T0, db, calls: usual('2026-03-20T07:20:00.000Z') })
    const old = compare.output.parse(
      await run(compare, { items: [{ name: 'Example Oat Drink 1 L', quantity: 1 }] }, stale.ctx),
    )
    expect(old.items[0]?.cheapest).toMatchObject({ landed: usd(249), source: 'amazon' })
  })
})
