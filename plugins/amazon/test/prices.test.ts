// Today's prices (#1020) from the hand-written Buy Again page, with a fake browser and a fake
// clock: the parser, one read a day of at most two pages, nothing with the browser closed, and
// amazon.priceMoved once per move. Invented products and prices only.
import type { ActionContract, PluginContext } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { importOrders, usual } from '../contract.ts'
import { amazonPlugin } from '../server/index.ts'
import { parseBuyAgain } from '../server/pages.ts'
import { readPrices } from '../server/prices.ts'
import { prices } from '../server/schema.ts'
import { loadShop } from '../server/shop.ts'
import { fixture } from './fixtures.ts'

const plugin = amazonPlugin({ fetchPicture: () => Promise.reject(new Error('no pictures here')) })
const noPictures = () => Promise.reject(new Error('no pictures here'))

const run = async <I extends z.ZodType, O extends z.ZodType>(
  contract: ActionContract<I, O>,
  input: z.input<I>,
  ctx: PluginContext,
): Promise<z.output<O>> => {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error(`no action ${contract.name}`)
  return contract.output.parse(await found.run(contract.input.parse(input), ctx))
}

// Oat drink in two orders at 2.49 (moves), the phone stand in two at 9.99 (moves up), the dish
// soap once (never moves).
const CSV = [
  'Website,Order ID,Order Date,Currency,Unit Price,ASIN,Quantity,Order Status,Product Name',
  'Amazon.com,111-0000001-0000001,2026-02-01T15:00:00Z,USD,2.49,B0EXAMPLE1,1,Closed,Example Oat Drink 1 L',
  'Amazon.com,111-0000002-0000002,2026-03-01T15:00:00Z,USD,2.49,B0EXAMPLE1,1,Closed,Example Oat Drink 1 L',
  'Amazon.com,111-0000001-0000001,2026-02-01T15:00:00Z,USD,9.99,B0EXAMPLE2,1,Closed,Example Phone Stand',
  'Amazon.com,111-0000002-0000002,2026-03-01T15:00:00Z,USD,9.99,B0EXAMPLE2,1,Closed,Example Phone Stand',
  'Amazon.com,111-0000003-0000003,2026-03-05T15:00:00Z,USD,5.00,B0EXAMPLE3,1,Closed,Example Dish Soap',
  '',
].join('\n')

const BUY_AGAIN = fixture('buy-again.html')

type Browser = NonNullable<FakeContextOptions['browser']>

// Kept async so each call site reads as the setup step it is.
const home = (now: Date, browser: Browser, db = testDb(plugin.migrations)) =>
  Promise.resolve(fakeContext({ now, db, browser }))
const linked: Browser = {
  state: { linked: true, allowed: ['www.amazon.com'] },
  page: (url) => ({ url, html: BUY_AGAIN }),
}

describe('parseBuyAgain', () => {
  it('reads products with a price, one out of stock and one with no price shown', () => {
    const page = parseBuyAgain(BUY_AGAIN, 'USD')
    expect(page?.next).toBeNull()
    expect(page?.products.map((p) => [p.asin, p.priceMinor, p.inStock])).toEqual([
      ['B0EXAMPLE1', 219, true],
      ['B0EXAMPLE2', 1199, true],
      ['B0EXAMPLE3', 399, false],
      ['B0EXAMPLE4', null, true],
    ])
    expect(page?.products[0]).toMatchObject({
      name: 'Example Oat Drink 1 L',
      imageSrc: 'https://m.media-amazon.com/images/I/71exOatDr1._AC_UL232_.jpg',
    })
    expect(parseBuyAgain(fixture('search.html'), 'USD')).toBeNull()
  })
})

describe('amazon.readPrices', () => {
  it('reads once a day, at most two pages, only what the owner bought, and nothing while away', async () => {
    const db = testDb(plugin.migrations)
    const day1 = await home(new Date('2026-04-02T07:20:00.000Z'), linked, db)
    await run(importOrders, { csv: CSV }, day1.ctx)
    // With a next page every time, the read still stops at two.
    const paged = await home(
      new Date('2026-04-02T07:20:00.000Z'),
      {
        ...linked,
        page: (url) => ({
          url,
          html: BUY_AGAIN.replace(
            '</body>',
            '<ul class="a-pagination"><li class="a-last"><a href="/gp/buyagain?page=2">Next</a></li></ul></body>',
          ),
        }),
      },
      db,
    )
    expect(await readPrices(paged.ctx, await loadShop(paged.ctx), noPictures)).toEqual({
      pages: 2,
      why: null,
    })
    expect(paged.fetched).toEqual([
      'https://www.amazon.com/gp/buyagain',
      'https://www.amazon.com/gp/buyagain?page=2',
    ])
    // B0EXAMPLE4 was never bought: no price is kept for it.
    const kept = await paged.ctx.db.select({ asin: prices.asin }).from(prices)
    expect(kept.map((r) => r.asin).sort()).toEqual(['B0EXAMPLE1', 'B0EXAMPLE2', 'B0EXAMPLE3'])
    // The same day again fetches nothing.
    const again = await home(new Date('2026-04-02T12:00:00.000Z'), linked, db)
    expect(await readPrices(again.ctx, await loadShop(again.ctx), noPictures)).toEqual({
      pages: 0,
      why: null,
    })
    expect(again.fetched).toEqual([])
    // The next day with the browser closed: nothing fetched, and it says why.
    const away = await home(
      new Date('2026-04-03T07:20:00.000Z'),
      { ...linked, state: { linked: true, away: true, allowed: ['www.amazon.com'] } },
      db,
    )
    const closed = await readPrices(away.ctx, await loadShop(away.ctx), noPictures)
    expect(closed.pages).toBe(0)
    expect(closed.why).toBe('The browser is closed: open it and try again.')
    expect(away.fetched).toEqual([])
  })

  it('sends priceMoved once for a 12% drop and a 20% rise, not for one order, not again next day', async () => {
    const db = testDb(plugin.migrations)
    const seed = await home(new Date('2026-04-02T07:20:00.000Z'), linked, db)
    await run(importOrders, { csv: CSV }, seed.ctx)
    // Oat drink 2.49 to 2.19 is 12% down; the phone stand 9.99 to 11.99 is 20% up; the soap was
    // ordered once.
    const day1 = await home(new Date('2026-04-02T07:20:00.000Z'), linked, db)
    await readPrices(day1.ctx, await loadShop(day1.ctx), noPictures)
    expect(
      day1.emitted.filter((e) => e.topic === 'amazon.priceMoved').map((e) => e.payload),
    ).toEqual([
      {
        asin: 'B0EXAMPLE1',
        wasMinor: 249,
        nowMinor: 219,
        currency: 'USD',
        pct: -12,
        direction: 'down',
        at: '2026-04-02T07:20:00.000Z',
      },
      {
        asin: 'B0EXAMPLE2',
        wasMinor: 999,
        nowMinor: 1199,
        currency: 'USD',
        pct: 20,
        direction: 'up',
        at: '2026-04-02T07:20:00.000Z',
      },
    ])
    const day2 = await home(new Date('2026-04-03T07:20:00.000Z'), linked, db)
    await readPrices(day2.ctx, await loadShop(day2.ctx), noPictures)
    expect(day2.fetched).toHaveLength(1)
    expect(day2.emitted.filter((e) => e.topic === 'amazon.priceMoved')).toEqual([])

    const found = await run(usual, { query: 'oat drink' }, day2.ctx)
    expect(found.products[0]?.priceNow).toEqual({
      minor: 219,
      currency: 'USD',
      seenAt: '2026-04-03T07:20:00.000Z',
    })
    expect(found.products[0]?.lowest).toEqual({ minor: 219, currency: 'USD' })
  })

  it('answers null for priceNow and lowest with no price read, and nothing else changes', async () => {
    const fake = await home(new Date('2026-04-02T07:20:00.000Z'), linked)
    await run(importOrders, { csv: CSV }, fake.ctx)
    const found = await run(usual, { query: 'oat drink' }, fake.ctx)
    // Prices paid are there; with no Buy Again read, both new fields are null.
    expect(found.products[0]).toMatchObject({
      asin: 'B0EXAMPLE1',
      times: 2,
      units: 2,
      lastPrice: { minor: 249, currency: 'USD' },
      priceNow: null,
      lowest: null,
    })
  })
})
