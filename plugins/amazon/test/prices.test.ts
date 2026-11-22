// Today's prices (#1020, #1039) from the hand-written Buy Again page, with a fake browser and a
// fake clock: the parser, the day's read (left open with nothing bought, read again once orders
// add products, at most six pages a day going on through a long list), nothing with the browser
// closed, amazon.priceMoved once per move, amazon.prices, the daily line and the rise nudge.
// Invented products and prices only.
import { masterProblems, type ActionContract, type PluginContext } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { importOrders, prices as pricesAction, usual } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { amazonPlugin } from '../server/index.ts'
import { parseBuyAgain } from '../server/pages.ts'
import { PRICE_PAGES, readPrices } from '../server/prices.ts'
import { prices } from '../server/schema.ts'
import { loadShop } from '../server/shop.ts'
import { getState } from '../server/state.ts'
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
  it('reads once a day, only what the owner bought, and nothing while away', async () => {
    const db = testDb(plugin.migrations)
    const day1 = await home(new Date('2026-04-02T07:20:00.000Z'), linked, db)
    await run(importOrders, { csv: CSV }, day1.ctx)
    // A next link that doesn't go on (page 2 names page 2 again) ends the list: two pages.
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

const HEADER =
  'Website,Order ID,Order Date,Currency,Unit Price,ASIN,Quantity,Order Status,Product Name'

// Twenty products bought once each, and a Buy Again list of twenty pages, one product a page.
const ASINS = Array.from({ length: 20 }, (_, i) => `B0PRICE${String(i + 1).padStart(3, '0')}`)
const MANY = [
  HEADER,
  ...ASINS.map(
    (a) =>
      `Amazon.com,111-0000009-0000009,2026-03-01T15:00:00Z,USD,3.00,${a},1,Closed,Synthetic ${a}`,
  ),
  '',
].join('\n')
const cell = (asin: string) =>
  `<div id="gridCell-${asin}"><div class="almGridDesktopAsinInfoSummary" data-asin="${asin}"><a id="title-${asin}"><span class="a-truncate-full">Synthetic ${asin}</span></a><span class="a-price"><span class="a-offscreen">$3.10</span></span><div class="atc-faceout-container"></div></div></div>`
const pageOf = (n: number) =>
  `<html><body><div class="alm-grid-desktop-grid-container">${cell(ASINS[n - 1] ?? '')}</div>${
    n < ASINS.length
      ? `<ul class="a-pagination"><li class="a-last"><a href="/gp/buyagain?page=${String(n + 1)}">Next</a></li></ul>`
      : ''
  }</body></html>`
const longPage = (url: string) => ({
  url,
  html: pageOf(Number(new URL(url).searchParams.get('page') ?? '1')),
})
const long: Browser = { ...linked, page: longPage }
const pageUrl = (n: number) =>
  n === 1
    ? 'https://www.amazon.com/gp/buyagain'
    : `https://www.amazon.com/gp/buyagain?page=${String(n)}`

describe('the day’s price read (#1039)', () => {
  it('leaves the day open with nothing bought, and reads again once orders add products', async () => {
    const db = testDb(plugin.migrations)
    const early = await home(new Date('2026-04-02T07:20:00.000Z'), linked, db)
    expect(await readPrices(early.ctx, await loadShop(early.ctx), noPictures)).toEqual({
      pages: 0,
      why: null,
    })
    expect(early.fetched).toEqual([])
    expect(await getState(early.ctx, 'pricesDay')).toBeNull()

    // Minutes later the first order arrives: its product gets today's price.
    const later = await home(new Date('2026-04-02T07:30:00.000Z'), linked, db)
    await run(importOrders, { csv: [HEADER, CSV.split('\n')[5], ''].join('\n') }, later.ctx)
    expect((await readPrices(later.ctx, await loadShop(later.ctx), noPictures)).pages).toBe(1)
    const kept = async () =>
      (await later.ctx.db.select({ asin: prices.asin }).from(prices)).map((r) => r.asin).sort()
    expect(await kept()).toEqual(['B0EXAMPLE3'])
    // Nothing new bought: today stays read.
    expect((await readPrices(later.ctx, await loadShop(later.ctx), noPictures)).pages).toBe(0)
    // An import adds products: today's prices are read once more.
    await run(importOrders, { csv: CSV }, later.ctx)
    expect((await readPrices(later.ctx, await loadShop(later.ctx), noPictures)).pages).toBe(1)
    expect(await kept()).toEqual(['B0EXAMPLE1', 'B0EXAMPLE2', 'B0EXAMPLE3'])

    // On a long list: the day's first read took two pages and the turn sits at page 9, then a
    // new order's product (first on Buy Again, the newest) gets its price from page 1.
    const NEWEST = 'B0PRICE001'
    const db2 = testDb(plugin.migrations)
    const seed = await home(new Date('2026-04-01T12:00:00.000Z'), long, db2)
    const older = MANY.split('\n').filter((l) => !l.includes(NEWEST))
    await run(importOrders, { csv: older.join('\n') }, seed.ctx)
    const day1 = await home(new Date('2026-04-02T07:20:00.000Z'), long, db2)
    await readPrices(day1.ctx, await loadShop(day1.ctx), noPictures)
    const stops: Browser = {
      ...long,
      page: (url) => (url === pageUrl(9) ? 'too-many' : longPage(url)),
    }
    const day2 = await home(new Date('2026-04-03T07:20:00.000Z'), stops, db2)
    expect((await readPrices(day2.ctx, await loadShop(day2.ctx), noPictures)).pages).toBe(2)
    const ordered = await home(new Date('2026-04-03T10:00:00.000Z'), long, db2)
    const csv = `${HEADER}\nAmazon.com,111-0000010-0000010,2026-04-03T09:00:00Z,USD,3.00,${NEWEST},1,Closed,Synthetic ${NEWEST}\n`
    await run(importOrders, { csv }, ordered.ctx)
    await readPrices(ordered.ctx, await loadShop(ordered.ctx), noPictures)
    expect(ordered.fetched).toEqual([1, 2, 3, 4].map(pageUrl))
    const newest = await db2.select({ day: prices.day }).from(prices).where(eq(prices.asin, NEWEST))
    expect(newest).toEqual([{ day: '2026-04-03' }])
    // The turn wasn't moved: the next day goes on from page 9.
    const day3 = await home(new Date('2026-04-04T07:20:00.000Z'), long, db2)
    await readPrices(day3.ctx, await loadShop(day3.ctx), noPictures)
    expect(day3.fetched[0]).toBe(pageUrl(9))
  })

  it('goes on through a long list, at most six pages a day, so a week prices every product', async () => {
    const db = testDb(plugin.migrations)
    const seed = await home(new Date('2026-04-01T12:00:00.000Z'), long, db)
    await run(importOrders, { csv: MANY }, seed.ctx)
    const fetched: string[][] = []
    for (let d = 0; d < 7; d += 1) {
      const day = await home(new Date(Date.UTC(2026, 3, 2 + d, 7, 20)), long, db)
      await readPrices(day.ctx, await loadShop(day.ctx), noPictures)
      expect(day.fetched.length).toBeLessThanOrEqual(PRICE_PAGES)
      fetched.push(day.fetched)
    }
    // Each day starts where the last stopped, and after the last page comes the first again.
    expect(fetched[0]).toEqual([1, 2, 3, 4, 5, 6].map(pageUrl))
    expect(fetched[1]).toEqual([7, 8, 9, 10, 11, 12].map(pageUrl))
    expect(fetched[3]).toEqual([19, 20, 1, 2, 3, 4].map(pageUrl))
    const kept = await db.selectDistinct({ asin: prices.asin }).from(prices)
    expect(kept.map((r) => r.asin).sort()).toEqual(ASINS)
  })

  it('lists the moves rises first, counts the day’s rises in the daily line, and starts the nudge', async () => {
    const db = testDb(plugin.migrations)
    const fake = await home(new Date('2026-04-02T07:20:00.000Z'), linked, db)
    await run(importOrders, { csv: CSV }, fake.ctx)
    await readPrices(fake.ctx, await loadShop(fake.ctx), noPictures)
    // The phone stand 9.99 to 11.99 (+20%); the soap 5.00 to 3.99 (-20%); the oat drink 2.49 to
    // 2.19 (-12%).
    const listed = await run(pricesAction, {}, fake.ctx)
    expect(listed.today).toBe('2026-04-02')
    expect(listed.moves.map((m) => [m.asin, m.direction, m.pct])).toEqual([
      ['B0EXAMPLE2', 'up', 20],
      ['B0EXAMPLE3', 'down', -20],
      ['B0EXAMPLE1', 'down', -12],
    ])
    expect(listed.moves[0]).toMatchObject({
      name: 'Example Phone Stand',
      paid: { minor: 999, currency: 'USD' },
      paidDay: '2026-03-01',
      now: { minor: 1199, currency: 'USD' },
      nowDay: '2026-04-02',
      times: 2,
      url: 'https://www.amazon.com/dp/B0EXAMPLE2',
    })

    expect(await plugin.knows?.dailyLine('2026-04-02', fake.ctx)).toBe(
      '1 thing you buy costs more today.',
    )
    expect(await plugin.knows?.dailyLine('2026-04-03', fake.ctx)).toBeNull()

    // The rise (bought twice, 20% up) starts the nudge, once for the day; core holds it while
    // the owner has it off, as it ships.
    expect(fake.nudgesStarted.map((n) => [n.nudge, n.key])).toEqual([['amazon.priceRose', 'rise']])
    const master = manifest.master
    if (master === undefined) throw new Error('no master')
    expect(master.nudges?.map((n) => n.name)).toEqual(['amazon.priceRose'])
    expect(
      masterProblems('amazon', master, {
        actions: plugin.actions.map((a) => ({
          name: a.contract.name,
          mutates: a.contract.mutates,
        })),
        commands: plugin.commands.map((c) => c.command),
        events: plugin.events.map((e) => e.topic),
      }),
    ).toEqual([])
  })
})
