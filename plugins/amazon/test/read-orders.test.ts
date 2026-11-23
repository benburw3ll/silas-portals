// The order reader (#1017) with the fake browser playing the owner's: the orders list read once,
// drawn, and an order's details page fetched for a new order only, on a fake clock; and what a
// later order does to the lines the cart sent (#1019). Invented
// orders, products, people and prices only (the hand-written fixtures under fixtures/pages/).
import type { ActionContract, JobContext, PluginContext, PluginDb } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  arriving,
  basket as basketAction,
  importOrders,
  order as orderAction,
  orderList,
  orders as ordersAction,
  overview,
  refresh,
  usual,
} from '../contract.ts'
import { amazonPlugin, DRAWN_STEP, SET_UP_STEP } from '../server/index.ts'
import { STOP_TEXT } from '../server/reading.ts'
import { basket, lines, orders, state, unread, wishes } from '../server/schema.ts'
import { loadShop } from '../server/shop.ts'
import type { SkeletonKind } from '../server/skeleton.ts'
import { fixture } from './fixtures.ts'

// A Tuesday, at noon.
const NOW = new Date('2026-03-10T12:00:00.000Z')
const HOUR = 3_600_000
const STORE = 'www.amazon.com'
const LIST = `https://${STORE}/your-orders/orders`
const details = (id: string) => `https://${STORE}/your-orders/order-details?orderID=${id}`
const DETAILS: Record<string, string> = {
  '113-0000001-0000001': 'order-details-1.html',
  '113-0000002-0000002': 'order-details-2.html',
  '113-0000003-0000003': 'order-details-3.html',
  '113-0000004-0000004': 'order-details-4.html',
}
// What the pages hold that the portal must never keep.
const PRIVATE = [
  'Example Person',
  'Zorbulon Lane 1',
  'Example Town',
  'EXAMPLETRACK',
  'Example Card 0000',
  'Example gift note',
]

const skeletons: { kind: SkeletonKind; text: string }[] = []
const plugin = amazonPlugin({
  fetchPicture: () => Promise.resolve(new Response(null, { status: 404 })),
  writeSkeleton: (_ctx, kind, text) => {
    skeletons.push({ kind, text })
    return Promise.resolve()
  },
})

const run = async <I extends z.ZodType, O extends z.ZodType>(
  contract: ActionContract<I, O>,
  input: z.input<I>,
  ctx: PluginContext,
): Promise<z.output<O>> => {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error(`no action ${contract.name}`)
  return contract.output.parse(await found.run(contract.input.parse(input), ctx))
}

const readJob = async (ctx: PluginContext) => {
  const job = plugin.jobs.find((j) => j.name === 'amazon.readOrders')
  if (job === undefined) throw new Error('no amazon.readOrders')
  const run: JobContext = { ...ctx, scheduledFor: ctx.now() }
  await job.run(run)
}

let db: PluginDb
beforeEach(() => {
  db = testDb(plugin.migrations)
  skeletons.length = 0
})

/**
 * The owner's browser, linked, with the store allowed and drawn reading on: the drawn list, the
 * fetched list's empty cards, and each order's details page.
 */
const browser = (
  list = fixture('orders-drawn.html'),
  page: (url: string) => string | null = () => null,
): NonNullable<FakeContextOptions['browser']> => ({
  state: { linked: true, allowed: [STORE], drawn: [STORE] },
  page: (url, how) => {
    const own = page(url)
    if (own !== null) return { url, html: own }
    if (url === LIST) return { url, html: how.drawn ? list : fixture('orders-fetched.html') }
    const file = DETAILS[new URL(url).searchParams.get('orderID') ?? '']
    return file === undefined
      ? { url, status: 404, html: '<html><body></body></html>' }
      : { url, html: fixture(file) }
  },
})

const home = (at: Date, play = browser()) =>
  fakeContext({ now: at, db, browser: play, wants: { store: 'amazon.com' } })

const topics = (fake: ReturnType<typeof home>, topic: string) =>
  fake.emitted.filter((e) => e.topic === topic).map((e) => e.payload)

describe('amazon.readOrders', () => {
  it('reads the list once, drawn, and the details of each new order, open ones first', async () => {
    const fake = home(NOW)
    await readJob(fake.ctx)
    expect(fake.drawnReads).toEqual([LIST])
    expect(fake.fetched).toEqual([
      details('113-0000001-0000001'),
      details('113-0000003-0000003'),
      details('113-0000002-0000002'),
      details('113-0000004-0000004'),
    ])
    const open = await run(arriving, {}, fake.ctx)
    expect(open.orders.map((o) => [o.orderId, o.status, o.expectedDay])).toEqual([
      ['113-0000001-0000001', 'shipped', '2026-03-11'],
      ['113-0000003-0000003', 'shipped', '2026-03-12'],
    ])
    expect(open.orders[0]?.items).toEqual([
      {
        asin: 'B0EXOAT001',
        name: 'Example Oat Drink 1 L',
        quantity: 2,
        unitPrice: { minor: 249, currency: 'USD' },
        image: null,
        url: 'https://www.amazon.com/dp/B0EXOAT001',
      },
    ])
    expect(open.orders[0]?.total).toEqual({ minor: 498, currency: 'USD' })
    const view = await run(overview, {}, fake.ctx)
    expect([view.orders, view.lines, view.arriving, view.store]).toEqual([4, 8, 2, STORE])
    // The list was read: the body's first read of the orders is done (#1031).
    expect(view.source).toMatchObject({ ordersAt: NOW.toISOString(), paused: false })
    // Only the order placed since reading began is news; the older ones are history.
    expect(topics(fake, 'amazon.ordered')).toEqual([
      { orderId: '113-0000001-0000001', items: 1, units: 2, at: NOW.toISOString() },
    ])
    expect(topics(fake, 'amazon.delivered')).toEqual([])
    expect(topics(fake, 'amazon.imported')).toEqual([
      { added: 8, orders: 4, at: NOW.toISOString() },
    ])
    // The card it didn't know is counted, and its structure kept for the fix: no text of it.
    expect(skeletons.map((s) => s.kind)).toEqual(['orders'])
    for (const value of ['113-0000005', 'Example', 'B0EX']) {
      expect(skeletons[0]?.text).not.toContain(value)
    }
    // No address, recipient, payment, gift note or tracking value reaches any column.
    const kept = JSON.stringify([
      await db.select().from(lines),
      await db.select().from(orders),
      await db.select().from(state),
      await db.select().from(basket),
      await db.select().from(wishes),
      await db.select().from(unread),
    ])
    for (const value of PRIVATE) expect(kept).not.toContain(value)
  })

  it('reads a grocery order from its second-layout page, and keeps the rest as not read (#1034)', async () => {
    const said: { fields: unknown; msg: string }[] = []
    const keep = (fields: unknown, msg: string) => {
      said.push({ fields, msg })
    }
    const log = { debug: keep, info: keep, warn: keep, error: keep }
    const grocery = (at: Date, ufpo: Record<string, string>) =>
      fakeContext({
        now: at,
        db,
        log,
        wants: { store: 'amazon.com' },
        browser: browser(
          fixture('orders-grocery.html'),
          (url) => ufpo[new URL(url).searchParams.get('orderID') ?? ''] ?? null,
        ),
      })
    const UFPO = fixture('order-details-ufpo.html')
    const fake = grocery(NOW, { '113-0000013-0000013': UFPO })
    await readJob(fake.ctx)
    // Order 13's card named no product; its details page did. 11, 12 and 14's pages failed (14's
    // card is in status words the reader doesn't know, read all the same): each a row with its
    // day and its link.
    const list = await run(orderList, {}, fake.ctx)
    expect(list.orders.map((o) => [o.orderId, o.day, o.read, o.items.length])).toEqual([
      ['113-0000011-0000011', '2026-03-09', false, 0],
      ['113-0000012-0000012', '2026-03-08', false, 0],
      ['113-0000013-0000013', '2026-03-07', true, 3],
      ['113-0000014-0000014', '2026-03-06', false, 0],
    ])
    expect(list.orders[0]?.url).toBe(
      `https://${STORE}/gp/your-account/order-details?orderID=113-0000011-0000011`,
    )
    expect(list.orders[2]?.items.map((i) => [i.asin, i.quantity, i.unitPrice?.minor])).toEqual([
      ['B0EXAPPLE1', 2, 399],
      ['B0EXBANAN1', 1, 359],
      ['B0EXSPIN02', 1, 349],
    ])
    // Only every order and no words: a not-read order has no products to match or status to sort.
    expect((await run(orderList, { status: 'delivered' }, fake.ctx)).orders).toHaveLength(1)
    const lineList = await run(ordersAction, {}, fake.ctx)
    expect(lineList.lines.map((l) => l.orderId)).toEqual(Array(3).fill('113-0000013-0000013'))
    expect(lineList.unread.map((u) => [u.orderId, u.day, u.read])).toEqual([
      ['113-0000011-0000011', '2026-03-09', false],
      ['113-0000012-0000012', '2026-03-08', false],
      ['113-0000014-0000014', '2026-03-06', false],
    ])
    // One reason word per order left out, and nothing of the pages.
    expect(said.filter((l) => l.msg === 'order not read').map((l) => l.fields)).toEqual([
      { step: 'details', reason: 'details-failed' },
      { step: 'details', reason: 'details-failed' },
      { step: 'details', reason: 'details-failed' },
    ])
    // Order 14's new status words, masked: one line, never its id, a name or a price.
    expect(said.filter((l) => l.msg === 'order status unknown').map((l) => l.fields)).toEqual([
      { step: 'list', reason: 'status-unknown', words: 'example * *' },
    ])
    for (const value of ['113-', 'Example', 'B0EX', 'Zorbulon']) {
      expect(JSON.stringify(said)).not.toContain(value)
    }

    // A later read that can read order 11 makes it an order like the others.
    const later = grocery(new Date(NOW.getTime() + HOUR), {
      '113-0000011-0000011': UFPO.replaceAll('113-0000013-0000013', '113-0000011-0000011'),
    })
    await readJob(later.ctx)
    const again = await run(orderList, {}, later.ctx)
    expect(again.orders.map((o) => [o.orderId, o.read])).toEqual([
      ['113-0000011-0000011', true],
      ['113-0000012-0000012', false],
      ['113-0000013-0000013', true],
      ['113-0000014-0000014', false],
    ])
    expect((await db.select().from(unread)).map((u) => u.orderId).sort()).toEqual([
      '113-0000012-0000012',
      '113-0000014-0000014',
    ])
    // Order 11's new lines take the store its card's links name (#1131): its apples are Amazon
    // Fresh's, from their newest line that names one (order 13's page named none).
    const apples = await run(usual, { query: 'apples' }, later.ctx)
    expect(apples.products.map((p) => [p.asin, p.times, p.store?.name])).toEqual([
      ['B0EXAPPLE1', 2, 'Amazon Fresh'],
    ])
  })

  it('reads an order whose status words are new, its status unknown, and moves it on later (#1034)', async () => {
    const ID = '113-0000014-0000014'
    const page = fixture('orders-grocery.html')
    const ufpo = fixture('order-details-ufpo.html').replaceAll('113-0000013-0000013', ID)
    const grocery = (at: Date, list: string) =>
      home(
        at,
        browser(list, (url) => (url === details(ID) ? ufpo : null)),
      )
    const statusOf = async (ctx: PluginContext) =>
      (await run(orderAction, { orderId: ID }, ctx)).order
    const first = grocery(NOW, page)
    await readJob(first.ctx)
    const read = await statusOf(first.ctx)
    expect([read?.status, read?.items.length]).toEqual(['unknown', 3])
    // A later read in words the reader knows moves it on, as any order.
    const came = page.replace('>Being packed by Example Store<', '>Delivered March 7<')
    const later = grocery(new Date(NOW.getTime() + HOUR), came)
    await readJob(later.ctx)
    expect((await statusOf(later.ctx))?.status).toBe('delivered')
    // New words again say nothing new of an order whose status is known.
    const again = grocery(new Date(NOW.getTime() + 2 * HOUR), page)
    await readJob(again.ctx)
    expect((await statusOf(again.ctx))?.status).toBe('delivered')
  })

  it('shares one read between the hourly job and a Refresh at the same time (#1031)', async () => {
    const fake = home(NOW)
    await Promise.all([readJob(fake.ctx), run(refresh, {}, fake.ctx)])
    // The list was read once, and every order was told once.
    expect(fake.drawnReads).toEqual([LIST])
    const told = topics(fake, 'amazon.ordered').map((p) => (p as { orderId: string }).orderId)
    expect(told.length).toBeGreaterThan(0)
    expect(new Set(told).size).toBe(told.length)
  })

  it('reads one page an hour when nothing is new, and tells a delivery once', async () => {
    await readJob(home(NOW).ctx)
    const quiet = home(new Date(NOW.getTime() + HOUR))
    await readJob(quiet.ctx)
    expect(quiet.drawnReads).toEqual([LIST])
    expect(quiet.fetched).toEqual([])
    expect(quiet.emitted.filter((e) => e.topic !== 'amazon.updated')).toEqual([])

    const came = fixture('orders-drawn.html').replace('>Arriving tomorrow<', '>Delivered today<')
    const later = home(new Date(NOW.getTime() + 2 * HOUR), browser(came))
    await readJob(later.ctx)
    expect(later.fetched).toEqual([])
    expect(topics(later, 'amazon.delivered')).toEqual([
      {
        orderId: '113-0000001-0000001',
        items: 1,
        units: 1,
        at: new Date(NOW.getTime() + 2 * HOUR).toISOString(),
      },
    ])
    const again = home(new Date(NOW.getTime() + 3 * HOUR), browser(came))
    await readJob(again.ctx)
    expect(topics(again, 'amazon.delivered')).toEqual([])
    expect(topics(again, 'amazon.ordered')).toEqual([])
  })

  it('keeps the name and price the export gave a line while its order moves to delivered', async () => {
    const setup = home(NOW)
    await run(
      importOrders,
      {
        csv: [
          'Website,Order ID,Order Date,Currency,Unit Price,ASIN,Quantity,Order Status,Product Name',
          'Amazon.com,113-0000001-0000001,2026-03-09T15:00:00Z,USD,2.29,B0EXOAT001,2,Shipped,"Example Oat Drink 1 L, Barista"',
          '',
        ].join('\n'),
      },
      setup.ctx,
    )
    const came = fixture('orders-drawn.html').replace('>Arriving tomorrow<', '>Delivered today<')
    const fake = home(new Date(NOW.getTime() + HOUR), browser(came))
    await readJob(fake.ctx)
    // It holds the order's lines already: no details page for it.
    expect(fake.fetched).not.toContain(details('113-0000001-0000001'))
    const out = await run(ordersAction, { query: 'oat' }, fake.ctx)
    expect(
      out.lines.map((l) => [l.name, l.unitPrice?.minor, l.orderStatus, l.deliveredDay]),
    ).toEqual([['Example Oat Drink 1 L, Barista', 229, 'delivered', '2026-03-10']])
    // An order the export brought isn't news to anyone.
    expect(topics(fake, 'amazon.ordered')).toEqual([])
  })

  it("fills a held line's local-market store from a later read, and keeps its name and price (#1131)", async () => {
    const setup = home(NOW)
    await run(
      importOrders,
      {
        csv: [
          'Website,Order ID,Order Date,Currency,Unit Price,ASIN,Quantity,Order Status,Product Name',
          'Amazon.com,113-0000002-0000002,2026-03-07T15:00:00Z,USD,3.49,B0EXSOAP01,2,Shipped,"Example Dish Soap, Lemon"',
          'Amazon.com,113-0000001-0000001,2026-03-09T15:00:00Z,USD,2.29,B0EXOAT001,2,Shipped,Example Oat Drink 1 L',
          '',
        ].join('\n'),
      },
      setup.ctx,
    )
    // The export names no store.
    expect((await db.select({ brand: lines.almBrand }).from(lines)).map((l) => l.brand)).toEqual([
      null,
      null,
    ])
    const fake = home(new Date(NOW.getTime() + HOUR))
    await readJob(fake.ctx)
    // Order 2's grocery card links the soap with Amazon Fresh's id; it held the line already.
    expect(fake.fetched).not.toContain(details('113-0000002-0000002'))
    const soap = await db
      .select({
        name: lines.name,
        price: lines.unitPriceMinor,
        quantity: lines.quantity,
        brand: lines.almBrand,
      })
      .from(lines)
      .where(eq(lines.asin, 'B0EXSOAP01'))
    expect(soap).toEqual([
      { name: 'Example Dish Soap, Lemon', price: 349, quantity: 2, brand: 'QW1hem9uIEZyZXNo' },
    ])
    const found = await run(usual, { query: 'dish soap' }, fake.ctx)
    expect(found.products[0]?.store).toEqual({ brand: 'QW1hem9uIEZyZXNo', name: 'Amazon Fresh' })
    // A product its links never named a store for is the main store's.
    expect((await run(usual, { query: 'oat drink' }, fake.ctx)).products[0]?.store).toBeNull()
  })

  it('stops at a sign-in, reads nothing past it, and clears it at the next good read', async () => {
    const signIn = home(NOW, browser(fixture('sign-in.html')))
    const read = await run(refresh, {}, signIn.ctx)
    expect(signIn.drawnReads).toEqual([LIST])
    // No search, no Buy Again: nothing more goes to Amazon while it wants a sign-in.
    expect(signIn.fetched).toEqual([])
    expect(read.note).toBe(STOP_TEXT['sign-in'])
    expect(read.source.attention).toBe('Sign in to Amazon in your browser')
    // A stop is no read of the list.
    expect(read.source.ordersAt).toBeNull()
    expect(await plugin.status?.(signIn.ctx)).toEqual({
      state: 'needs-setup',
      step: 'Sign in to Amazon in your browser',
    })
    // A details page that is a sign-in stops the read too.
    const half = home(
      new Date(NOW.getTime() + HOUR),
      browser(undefined, (url) =>
        url === details('113-0000001-0000001') ? fixture('sign-in.html') : null,
      ),
    )
    await readJob(half.ctx)
    expect(half.fetched).toEqual([details('113-0000001-0000001')])
    expect((await run(overview, {}, half.ctx)).source.attention).toBe(
      'Sign in to Amazon in your browser',
    )
    const good = home(new Date(NOW.getTime() + 2 * HOUR))
    await readJob(good.ctx)
    expect((await run(overview, {}, good.ctx)).source.attention).toBeNull()
    expect(await plugin.status?.(good.ctx)).toEqual({ state: 'ready' })
  })

  it('reads nothing with drawn reading off, and says what to switch on', async () => {
    const off = fakeContext({
      now: NOW,
      db,
      browser: {
        state: { linked: true, allowed: [STORE], drawn: [] },
        page: (url) => ({ url, html: fixture('buy-again.html') }),
      },
      wants: { store: 'amazon.com' },
    })
    await readJob(off.ctx)
    expect([off.drawnReads, off.fetched]).toEqual([[], []])
    expect((await run(overview, {}, off.ctx)).source).toMatchObject({ allowed: true, drawn: false })
    expect(await plugin.status?.(off.ctx)).toEqual({ state: 'needs-setup', step: DRAWN_STEP })
    const read = await run(refresh, {}, off.ctx)
    expect(read.note).toBe(STOP_TEXT['drawn-not-granted'])
    expect(off.drawnReads).toEqual([])
  })

  it('reads nothing while the owner paused the extension, and says where Resume is (#1031)', async () => {
    const paused = home(NOW, {
      ...browser(),
      state: { linked: true, allowed: [STORE], drawn: [STORE], paused: true },
    })
    await readJob(paused.ctx)
    const read = await run(refresh, {}, paused.ctx)
    expect([paused.drawnReads, paused.fetched]).toEqual([[], []])
    expect(read.note).toBe('The Silas extension is paused: press Resume reading on its page.')
    expect(read.source).toMatchObject({ paused: true, ordersAt: null })
  })

  it('reads the one store the owner allowed in the browser when no order or pick names one', async () => {
    const storeWith = async (allowed: string[]) =>
      (
        await loadShop(
          fakeContext({
            now: NOW,
            db,
            browser: {
              state: { linked: true, allowed, drawn: [] },
              page: (url) => ({ url, html: '' }),
            },
          }).ctx,
        )
      ).store
    expect(await storeWith([STORE])).toBe(STORE)
    expect(await storeWith([STORE, 'www.amazon.de'])).toBeNull()
    expect(await storeWith([])).toBeNull()
  })

  it('answers needs-setup, not a failure, where the process has no browser link at all', async () => {
    // What cli doctor has with core stopped: asking the link throws.
    const none = new Proxy(
      {},
      {
        get: () => {
          throw new Error('This core gives plugins no browser link.')
        },
      },
    ) as never
    const ctx: PluginContext = { ...fakeContext({ now: NOW, db }).ctx, browser: none }
    expect(await plugin.status?.(ctx)).toEqual({ state: 'needs-setup', step: SET_UP_STEP })
    expect((await loadShop(ctx)).store).toBeNull()
  })

  it('takes a list it does not know for a changed page, and keeps only its structure', async () => {
    const fake = home(NOW, browser(fixture('orders-unknown.html')))
    await readJob(fake.ctx)
    expect(fake.fetched).toEqual([])
    expect((await run(overview, {}, fake.ctx)).source.attention).toBe('Amazon changed its pages')
    expect(skeletons.map((s) => s.kind)).toEqual(['orders'])
    expect(skeletons[0]?.text).toContain(':article.example-order-tile')
    for (const value of ['Example', '113-', '$2.49', 'Coming soon', 'data-order']) {
      expect(skeletons[0]?.text).not.toContain(value)
    }
    expect(await db.select().from(orders)).toEqual([])
  })

  it('takes a sent line a later order holds out of the cart, closes its wish, and tells it', async () => {
    const sent = (asin: string, query: string, why: string, sentAt: string) => ({
      asin,
      name: asin,
      quantity: 1,
      query,
      state: 'sent',
      why,
      priceMinor: null,
      currency: null,
      sentAt,
      createdAt: sentAt,
      updatedAt: sentAt,
    })
    await db.insert(basket).values([
      // Order 3, placed March 4, holds it: an old order, but the cart's news.
      sent('B0EXSTAND1', 'phone stand', 'picked', '2026-03-03T18:00:00.000Z'),
      // Order 4 holding it was placed before it was sent: it waits.
      sent('B0EXTEA001', 'green tea', 'usual', '2026-03-05T18:00:00.000Z'),
      // Sent 15 days ago, and no order answers it: cleared.
      sent('B0EXOLD001', 'old thing', 'usual', '2026-02-23T11:00:00.000Z'),
    ])
    const candidate = { asin: 'B0EXSTAND1', name: 'Example Phone Stand', priceMinor: 1299 }
    await db.insert(wishes).values({
      words: 'phone stand',
      quantity: 1,
      state: 'carted',
      candidates: JSON.stringify([
        { ...candidate, currency: 'USD', rating: null, ratings: null, image: null },
      ]),
      askedVia: 'silas',
      createdAt: '2026-03-03T17:00:00.000Z',
      updatedAt: '2026-03-03T17:00:00.000Z',
    })
    const fake = home(NOW)
    await readJob(fake.ctx)
    const cart = await run(basketAction, {}, fake.ctx)
    expect(cart.lines.map((l) => l.asin)).toEqual(['B0EXTEA001'])
    expect((await db.select().from(wishes)).map((w) => w.state)).toEqual(['ordered'])
    expect(topics(fake, 'amazon.ordered').map((p) => (p as { orderId: string }).orderId)).toEqual([
      '113-0000001-0000001',
      '113-0000003-0000003',
    ])
    expect(topics(fake, 'amazon.basketChanged')).toHaveLength(1)
    // The words reach a listener through the action, never through the event.
    const held = await run(orderAction, { orderId: '113-0000003-0000003' }, fake.ctx)
    expect(held.order?.items.map((i) => [i.asin, i.asked])).toEqual([
      ['B0EXCABLE1', null],
      ['B0EXSTAND1', 'phone stand'],
    ])
    expect((await run(orderAction, { orderId: '113-0000009-0000009' }, fake.ctx)).order).toBeNull()
  })

  it('takes one odd details page for that order alone, and reads the orders after it', async () => {
    const odd = home(
      NOW,
      browser(undefined, (url) =>
        url === details('113-0000001-0000001') ? fixture('changed.html') : null,
      ),
    )
    await readJob(odd.ctx)
    expect(odd.fetched).toHaveLength(4)
    expect((await run(overview, {}, odd.ctx)).source.attention).toBeNull()
    expect(skeletons.map((s) => s.kind)).toEqual(['orders', 'order-details'])
    const stored = (await db.select().from(orders)).map((o) => o.orderId).sort()
    expect(stored).toEqual(['113-0000002-0000002', '113-0000003-0000003', '113-0000004-0000004'])
  })

  it('keeps an order with no day named on the way only while the first page shows it', async () => {
    const said: { fields: unknown; msg: string }[] = []
    const keep = (fields: unknown, msg: string) => {
      said.push({ fields, msg })
    }
    const log = { debug: keep, info: keep, warn: keep, error: keep }
    const card = (id: string, placed: string, status: string) => `
      <div class="order-card"><ul>
        <li class="order-header__header-list-item">
          <span class="a-text-caps">Order placed</span><span class="a-size-base">${placed}</span>
        </li>
        <li class="order-header__header-list-item"><div class="yohtmlc-order-id">
          <span class="a-color-secondary a-text-caps">Order #</span>
          <span class="a-color-secondary">${id}</span>
        </div></li></ul>
        <div class="delivery-box"><span class="delivery-box__primary-text">${status}</span>
          <div class="item-box"><a href="/dp/B0EXDISH01">Example Dish Soap</a></div>
        </div>
      </div>`
    const list = (cards: string) => `<div class="js-yo-main-content">${cards}</div>`
    const waiting = '113-0000002-0000002'
    // Its own page says the same as the card: asked there (#1091), it settles nothing.
    const itsPage = fixture('order-details-2.html').replace('Delivered March 8', 'Not yet shipped')
    const at = (hours: number, html: string) =>
      fakeContext({
        now: new Date(NOW.getTime() + hours * HOUR),
        db,
        log,
        wants: { store: 'amazon.com' },
        browser: browser(html, (url) => (url === details(waiting) ? itsPage : null)),
      })

    // The first page shows it, not yet shipped and with no day: on its way, as the page says.
    const first = at(0, list(card(waiting, 'March 9, 2026', 'Not yet shipped')))
    await readJob(first.ctx)
    expect((await run(arriving, {}, first.ctx)).orders.map((o) => [o.orderId, o.status])).toEqual([
      [waiting, 'ordered'],
    ])
    // Its status line, masked, once: what a card with no day says.
    expect(
      said.filter((l) => l.msg === 'order on its way with no day').map((l) => l.fields),
    ).toEqual([{ step: 'list', reason: 'no-day', history: false, words: 'not yet shipped' }])

    // An hour later the page shows another order only: nothing says the first is still coming.
    const later = at(1, list(card('113-0000004-0000004', 'March 10, 2026', 'Delivered today')))
    await readJob(later.ctx)
    expect((await run(arriving, {}, later.ctx)).orders).toEqual([])
    expect((await run(overview, {}, later.ctx)).arriving).toBe(0)
    const all = await run(orderList, {}, later.ctx)
    expect(all.orders.map((o) => [o.orderId, o.status])).toEqual([
      ['113-0000004-0000004', 'delivered'],
      [waiting, 'unknown'],
    ])
    const told = (await run(ordersAction, {}, later.ctx)).lines.filter((l) => l.orderId === waiting)
    expect(told.map((l) => [l.orderStatus, l.status])).toEqual(told.map(() => ['unknown', null]))
    expect(told.length).toBeGreaterThan(0)
    // What the page said stays stored: the list showing the order again makes it so again.
    const again = at(2, list(card(waiting, 'March 9, 2026', 'Not yet shipped')))
    await readJob(again.ctx)
    expect((await run(arriving, {}, again.ctx)).orders.map((o) => o.orderId)).toEqual([waiting])
  })

  it('never closes a sent line on an order the portal held before the confirm', async () => {
    // Order 1 placed today, read before the cart was sent with the same product again.
    const today = fixture('orders-drawn.html').replace('>March 9, 2026<', '>March 10, 2026<')
    await readJob(home(NOW, browser(today)).ctx)
    const sentAt = new Date(NOW.getTime() + HOUR).toISOString()
    await db.insert(basket).values({
      asin: 'B0EXOAT001',
      name: 'Example Oat Drink 1 L',
      quantity: 1,
      query: 'oat drink',
      state: 'sent',
      why: 'usual',
      sentAt,
      createdAt: sentAt,
      updatedAt: sentAt,
    })
    await readJob(home(new Date(NOW.getTime() + 2 * HOUR), browser(today)).ctx)
    expect((await db.select().from(basket)).map((b) => b.state)).toEqual(['sent'])
  })
})

describe('settling held orders (#1091)', () => {
  const EMPTY = '<div class="js-yo-main-content"></div>'
  const T = '2026-02-20T12:00:00.000Z'
  /** An order the portal holds, placed `n` minutes after T (so a larger n is newer). */
  const held = (n: number, status: string, expectedDay: string | null) => ({
    orderId: `113-00000${String(n)}-00000${String(n)}`,
    orderedAt: new Date(Date.parse(T) + n * 60_000).toISOString(),
    day: '2026-02-20',
    totalMinor: 499,
    currency: 'USD',
    status,
    expectedDay,
    deliveredDay: null,
    store: STORE,
    source: 'browser',
    seenAt: T,
    createdAt: T,
    updatedAt: T,
  })
  const idOf = (url: string) => new URL(url).searchParams.get('orderID') ?? ''

  it('asks five held orders their own page, takes what it says, and waits a week on the rest', async () => {
    await db.insert(orders).values([
      // The walk read it as "ordered" with no day; its page says only when it was placed.
      held(21, 'ordered', null),
      // Words the reader didn't know; its page holds a delivery note.
      held(22, 'unknown', null),
      // Shipped, its day gone by; its page's words are new to the reader.
      held(23, 'shipped', '2026-03-01'),
      // Three more: their pages don't answer.
      held(17, 'unknown', null),
      held(18, 'unknown', null),
      held(19, 'unknown', null),
      // Not for settling: still expected, and one that came.
      held(24, 'shipped', '2026-03-12'),
      held(25, 'delivered', null),
    ])
    await db.insert(lines).values({
      orderId: '113-0000021-0000021',
      asin: 'B0EXOATS01',
      name: 'Example Rolled Oats 1 kg',
      quantity: 1,
      unitPriceMinor: 349,
      currency: 'USD',
      status: 'Ordered',
      website: STORE,
      orderedAt: T,
      day: '2026-02-20',
      source: 'browser',
      image: null,
      createdAt: T,
      updatedAt: T,
    })
    const pages: Record<string, string> = {
      '113-0000021-0000021': fixture('order-details-ufpo-ordered.html'),
      '113-0000022-0000022': fixture('order-details-left.html'),
      '113-0000023-0000023': fixture('order-details-left.html')
        .replaceAll('113-0000022-0000022', '113-0000023-0000023')
        .replace('Your package was left', 'Signed for'),
    }
    const at = (hours: number) =>
      home(
        new Date(NOW.getTime() + hours * HOUR),
        browser(EMPTY, (url) => pages[idOf(url)] ?? null),
      )
    const statuses = async () =>
      Object.fromEntries(
        (await db.select().from(orders)).map((o) => [o.orderId.slice(9, 11), o.status]),
      )

    // The newest five that aren't known, each asked once.
    const first = at(0)
    await readJob(first.ctx)
    expect(first.fetched.map(idOf)).toEqual([
      '113-0000023-0000023',
      '113-0000022-0000022',
      '113-0000021-0000021',
      '113-0000019-0000019',
      '113-0000018-0000018',
    ])
    expect(await statuses()).toMatchObject({
      21: 'delivered',
      22: 'delivered',
      23: 'shipped',
      24: 'shipped',
      19: 'unknown',
    })
    // The five pages count in the walk's pages for the day.
    const day = (await db.select().from(state)).find((s) => s.key === 'historyDay')
    expect(JSON.parse(day?.value ?? 'null')).toEqual({ day: '2026-03-10', pages: 5 })
    // Its lines follow, and it is history: no order event.
    expect((await db.select().from(lines)).map((l) => l.status)).toEqual(['Shipped'])
    expect(topics(first, 'amazon.ordered')).toEqual([])
    expect(topics(first, 'amazon.delivered')).toEqual([])
    expect(
      (await run(orderList, {}, first.ctx)).orders
        .filter((o) => ['21', '22', '23'].includes(o.orderId.slice(9, 11)))
        .map((o) => o.status),
    ).toEqual(['unknown', 'delivered', 'delivered'])

    // An hour later only the one not asked yet is; the ones its page didn't settle wait.
    const second = at(1)
    await readJob(second.ctx)
    expect(second.fetched.map(idOf)).toEqual(['113-0000017-0000017'])
    // After a week they are asked again, and so is the one whose day has gone by since.
    const later = at(8 * 24)
    await readJob(later.ctx)
    expect(later.fetched.map(idOf)).toEqual([
      '113-0000024-0000024',
      '113-0000023-0000023',
      '113-0000019-0000019',
      '113-0000018-0000018',
      '113-0000017-0000017',
    ])
  })

  it("asks nothing after a sign-in page stopped the read, nor once the day's pages are spent", async () => {
    await db.insert(orders).values(held(22, 'unknown', null))
    const stopped = home(NOW, browser(fixture('sign-in.html')))
    await readJob(stopped.ctx)
    expect(stopped.fetched).toEqual([])
    await db.insert(state).values({
      key: 'historyDay',
      value: JSON.stringify({ day: '2026-03-10', pages: 150 }),
      updatedAt: T,
    })
    const spent = home(NOW, browser(EMPTY))
    await readJob(spent.ctx)
    expect(spent.fetched).toEqual([])
  })

  it('leaves an order the first page still shows to the daily read, which tells when it came', async () => {
    const id = '113-0000002-0000002'
    const card = (status: string) => `<div class="js-yo-main-content"><div class="order-card"><ul>
      <li class="order-header__header-list-item">
        <span class="a-text-caps">Order placed</span><span class="a-size-base">March 10, 2026</span>
      </li>
      <li class="order-header__header-list-item"><div class="yohtmlc-order-id">
        <span class="a-color-secondary a-text-caps">Order #</span>
        <span class="a-color-secondary">${id}</span>
      </div></li></ul>
      <div class="delivery-box"><span class="delivery-box__primary-text">${status}</span>
        <div class="item-box"><a href="/dp/B0EXDISH01">Example Dish Soap</a></div>
      </div>
    </div></div>`
    // Its card is in words the reader doesn't know; its own page (order-details-2) says it came.
    const first = home(NOW, browser(card('Signed for at the desk')))
    await readJob(first.ctx)
    // One page: the reader's, for the new order's products. Settling did not ask it again.
    expect(first.fetched).toEqual([details(id)])
    expect((await db.select().from(orders)).map((o) => o.status)).toEqual(['unknown'])
    // The next read's card says it came: the daily read tells it, once.
    const later = home(new Date(NOW.getTime() + HOUR), browser(card('Delivered today')))
    await readJob(later.ctx)
    expect(topics(later, 'amazon.delivered')).toHaveLength(1)
  })
})
