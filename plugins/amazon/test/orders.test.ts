// Orders as a whole (ADR-0051): the export fills them, a home from before gets them at the
// migration, what is arriving is read from them, and the portal's state names both ways in.
// Invented products, order ids and values only; browser orders are written straight into the
// table, since no reader of Amazon's order pages exists yet (it waits on the owner).
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { ActionContract, PluginContext } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { arriving, importOrders, orderList, overview } from '../contract.ts'
import { amazonPlugin, DRAWN_STEP, SET_UP_STEP } from '../server/index.ts'
import { pageGood, readPage } from '../server/reading.ts'
import { basket, lines, orders, state, unread } from '../server/schema.ts'
import { statusChip } from '../ui/format.ts'
import { fixture } from './fixtures.ts'

const NOW = new Date('2026-03-10T12:00:00.000Z')
const plugin = amazonPlugin()

const run = async <I extends z.ZodType, O extends z.ZodType>(
  contract: ActionContract<I, O>,
  input: z.input<I>,
  ctx: PluginContext,
): Promise<z.output<O>> => {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error(`no action ${contract.name}`)
  return contract.output.parse(await found.run(contract.input.parse(input), ctx))
}

const home = (opts: FakeContextOptions = {}) =>
  fakeContext({ now: NOW, db: testDb(plugin.migrations), ...opts })

// Values the export holds that the portal must never keep.
const PRIVATE = ['Zorbulon Lane 1', 'Example Card 0000', 'EXAMPLETRACK000', 'Example gift note']
const HEADER =
  'Website,Order ID,Order Date,Currency,Unit Price,Total Owed,ASIN,Quantity,Payment Instrument Type,Order Status,Shipping Address,Billing Address,Carrier Name & Tracking Number,Product Name,Gift Message'
const csvRow = (order: string, asin: string, total: string, status: string, name: string) =>
  [
    'Amazon.com',
    order,
    '2026-03-01T15:00:00Z',
    'USD',
    '2.49',
    total,
    asin,
    '1',
    PRIVATE[1],
    status,
    PRIVATE[0],
    PRIVATE[0],
    PRIVATE[2],
    name,
    PRIVATE[3],
  ].join(',')
const CSV = [
  HEADER,
  csvRow('111-0000001-0000001', 'B0EXAMPLE1', '2.69', 'Closed', 'Example Oat Drink 1 L'),
  csvRow('111-0000001-0000001', 'B0EXAMPLE2', '5.38', 'Closed', 'Example Phone Stand'),
  csvRow('111-0000002-0000002', 'B0EXAMPLE3', '1.00', 'Cancelled', 'Example Dish Soap'),
  '',
].join('\n')

const T = '2026-03-01T15:00:00.000Z'
/** An order as a read of Amazon's pages would leave it. */
const browserOrder = (
  orderId: string,
  status: string,
  expectedDay: string | null,
  deliveredDay: string | null = null,
) => ({
  orderId,
  orderedAt: T,
  day: '2026-03-01',
  totalMinor: 499,
  currency: 'USD',
  status,
  expectedDay,
  deliveredDay,
  store: 'www.amazon.com',
  source: 'browser',
  seenAt: T,
  createdAt: T,
  updatedAt: T,
})
const browserLine = (orderId: string, asin: string, name: string) => ({
  orderId,
  asin,
  name,
  quantity: 1,
  unitPriceMinor: 249,
  currency: 'USD',
  status: null,
  website: 'Amazon.com',
  orderedAt: T,
  day: '2026-03-01',
  source: 'browser',
  image: null,
  createdAt: T,
  updatedAt: T,
})

describe('orders', () => {
  it('fills the orders from the export and keeps none of its private columns', async () => {
    const fake = home()
    await run(importOrders, { csv: CSV }, fake.ctx)
    const rows = await fake.ctx.db.select().from(orders).orderBy(orders.orderId)
    expect(rows.map((r) => [r.orderId, r.totalMinor, r.status, r.store, r.source])).toEqual([
      ['111-0000001-0000001', 807, 'delivered', 'www.amazon.com', 'export'],
      ['111-0000002-0000002', 100, 'cancelled', 'www.amazon.com', 'export'],
    ])
    // Every column of every table the portal has.
    const kept = JSON.stringify([
      await fake.ctx.db.select().from(lines),
      rows,
      await fake.ctx.db.select().from(state),
      await fake.ctx.db.select().from(basket),
    ])
    for (const value of PRIVATE) expect(kept).not.toContain(value)
    // An export never makes an order arrive.
    expect((await run(arriving, {}, fake.ctx)).orders).toEqual([])
  })

  it('lists what is arriving soonest first, and the one delivered today with today', async () => {
    const fake = home()
    await fake.ctx.db
      .insert(orders)
      .values([
        browserOrder('112-0000001-0000001', 'shipped', '2026-03-12'),
        browserOrder('112-0000002-0000002', 'out-for-delivery', '2026-03-10'),
        browserOrder('112-0000003-0000003', 'delivered', '2026-03-10', '2026-03-10'),
        browserOrder('112-0000004-0000004', 'cancelled', null),
      ])
    await fake.ctx.db
      .insert(lines)
      .values([
        browserLine('112-0000001-0000001', 'B0EXAMPLE1', 'Example Oat Drink 1 L'),
        browserLine('112-0000002-0000002', 'B0EXAMPLE2', 'Example Phone Stand'),
        browserLine('112-0000003-0000003', 'B0EXAMPLE3', 'Example Dish Soap'),
      ])
    const open = await run(arriving, {}, fake.ctx)
    expect(open.orders.map((o) => [o.orderId, o.status, o.expectedDay])).toEqual([
      ['112-0000002-0000002', 'out-for-delivery', '2026-03-10'],
      ['112-0000001-0000001', 'shipped', '2026-03-12'],
    ])
    expect(open.orders[0]?.items).toEqual([
      {
        asin: 'B0EXAMPLE2',
        name: 'Example Phone Stand',
        quantity: 1,
        unitPrice: { minor: 249, currency: 'USD' },
        image: null,
        url: 'https://www.amazon.com/dp/B0EXAMPLE2',
      },
    ])
    const today = await run(arriving, { today: true }, fake.ctx)
    expect(today.orders.map((o) => [o.orderId, o.deliveredDay])).toEqual([
      ['112-0000002-0000002', null],
      ['112-0000001-0000001', null],
      ['112-0000003-0000003', '2026-03-10'],
    ])
    expect((await run(overview, {}, fake.ctx)).arriving).toBe(2)
    expect(await plugin.knows?.dailyLine('2026-03-10', fake.ctx)).toBe('1 order delivered.')
  })

  it('counts an order whose status words are new as on the way only while its day is to come', async () => {
    const fake = home()
    await fake.ctx.db
      .insert(orders)
      .values([
        browserOrder('112-0000005-0000005', 'unknown', '2026-03-11'),
        browserOrder('112-0000006-0000006', 'unknown', null),
        browserOrder('112-0000007-0000007', 'unknown', '2026-03-09'),
      ])
    const open = await run(arriving, {}, fake.ctx)
    expect(open.orders.map((o) => o.orderId)).toEqual(['112-0000005-0000005'])
    expect((await run(overview, {}, fake.ctx)).arriving).toBe(1)
  })

  it('takes an order with no day to come as on the way only while the list still shows it', async () => {
    const fake = home()
    await fake.ctx.db.insert(orders).values([
      // The walk back found it weeks later, its card saying only that it was ordered.
      browserOrder('112-0000008-0000008', 'ordered', null),
      // Shipped, its day gone by, and past the list's first page since.
      browserOrder('112-0000009-0000009', 'shipped', '2026-03-08'),
      // The first page showed it at the last read: not yet shipped, no day named.
      browserOrder('112-0000010-0000010', 'ordered', null),
      // Past the first page too, but the day Amazon named is still to come.
      browserOrder('112-0000011-0000011', 'shipped', '2026-03-12'),
    ])
    await fake.ctx.db.insert(state).values({
      key: 'listed',
      value: JSON.stringify(['112-0000010-0000010']),
      updatedAt: T,
    })
    const open = await run(arriving, {}, fake.ctx)
    expect(open.orders.map((o) => [o.orderId, o.status])).toEqual([
      ['112-0000011-0000011', 'shipped'],
      ['112-0000010-0000010', 'ordered'],
    ])
    expect((await run(overview, {}, fake.ctx)).arriving).toBe(2)
    // Orders says the same: its Arriving filter, and no "ordered" or "shipped" left on the others.
    const filtered = await run(orderList, { status: 'arriving' }, fake.ctx)
    expect(filtered.orders.map((o) => o.orderId).sort()).toEqual([
      '112-0000010-0000010',
      '112-0000011-0000011',
    ])
    const all = await run(orderList, {}, fake.ctx)
    expect(all.orders.map((o) => [o.orderId, o.status])).toEqual([
      ['112-0000008-0000008', 'unknown'],
      ['112-0000009-0000009', 'unknown'],
      ['112-0000010-0000010', 'ordered'],
      ['112-0000011-0000011', 'shipped'],
    ])
    // The chip claims nothing of an order whose status isn't known and has no day to come.
    expect(statusChip({ status: 'unknown', expectedDay: null }, '2026-03-10')).toEqual({
      text: 'Status unknown',
      tone: 'neutral',
    })
    expect(statusChip({ status: 'unknown', expectedDay: '2026-03-11' }, '2026-03-10').text).toBe(
      'On the way',
    )
  })

  it('gives a home from before its orders at the migration', async () => {
    const from = fileURLToPath(new URL('../migrations/', import.meta.url))
    const dir = mkdtempSync(join(tmpdir(), 'amazon-orders-'))
    cpSync(from, dir, { recursive: true })
    mkdirSync(join(dir, '20261122000000_seed'))
    writeFileSync(
      join(dir, '20261122000000_seed', 'migration.sql'),
      [
        `INSERT INTO amazon_lines VALUES ('111-0000009-0000009', 'B0EXAMPLE1', 'Example Oat Drink 1 L', 1, 249, 'USD', 'Closed', 'Amazon.com', '${T}', '2026-03-01', '${T}', '${T}');`,
        `INSERT INTO amazon_lines VALUES ('111-0000008-0000008', 'B0EXAMPLE2', 'Example Phone Stand', 1, 999, 'USD', 'Cancelled', 'Amazon.com', '${T}', '2026-03-01', '${T}', '${T}');`,
      ].join('\n'),
    )
    try {
      const fake = fakeContext({ now: NOW, db: testDb(pathToFileURL(`${dir}/`)) })
      const rows = await fake.ctx.db.select().from(orders).orderBy(orders.orderId)
      expect(rows.map((r) => [r.orderId, r.status, r.source])).toEqual([
        ['111-0000008-0000008', 'cancelled', 'export'],
        ['111-0000009-0000009', 'delivered', 'export'],
      ])
      expect((await fake.ctx.db.select().from(lines)).map((l) => l.source)).toEqual([
        'export',
        'export',
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the state and the browser', () => {
  it('names both ways in, says when Amazon wants a sign-in, and is ready after a good read', async () => {
    const page = { html: fixture('sign-in.html') }
    const fake = home({
      browser: { state: { linked: true, allowed: ['www.amazon.co.uk'] }, page: () => page },
      wants: { store: 'amazon.co.uk' },
    })
    expect(await plugin.status?.(home().ctx)).toEqual({ state: 'needs-setup', step: SET_UP_STEP })
    // Linked and allowed, with drawn reading off: the switch, or the export (ADR-0052).
    expect(await plugin.status?.(fake.ctx)).toEqual({ state: 'needs-setup', step: DRAWN_STEP })
    const read = await readPage(fake.ctx, 'https://www.amazon.co.uk/gp/buyagain', 'buy-again')
    expect(read).toEqual({ ok: false, stop: 'sign-in' })
    expect(await plugin.status?.(fake.ctx)).toEqual({
      state: 'needs-setup',
      step: 'Sign in to Amazon in your browser',
    })
    const view = await run(overview, {}, fake.ctx)
    expect(view.store).toBe('www.amazon.co.uk')
    expect(view.source).toEqual({
      linked: true,
      away: false,
      allowed: true,
      drawn: false,
      acting: false,
      extensionOld: false,
      paused: false,
      readAt: null,
      ordersAt: null,
      attention: 'Sign in to Amazon in your browser',
    })
    // A page of another shape: Amazon changed its pages.
    page.html = fixture('changed.html')
    expect(await readPage(fake.ctx, 'https://www.amazon.co.uk/gp/buyagain', 'buy-again')).toEqual({
      ok: false,
      stop: 'changed',
    })
    await pageGood(fake.ctx)
    expect(await plugin.status?.(fake.ctx)).toEqual({ state: 'ready' })
    expect((await run(overview, {}, fake.ctx)).source.attention).toBeNull()
  })
})

describe('amazon.orderList', () => {
  /** Four orders, a day apart, the newest first: on the way, delivered, cancelled, delivered. */
  const seeded = async () => {
    const fake = home()
    const at = (day: string) => `${day}T15:00:00.000Z`
    const order = (id: string, day: string, status: string, store: string | null) => ({
      // The one on its way has a day still to come.
      ...browserOrder(id, status, status === 'shipped' ? '2026-03-12' : null),
      orderedAt: at(day),
      day,
      store,
    })
    await fake.ctx.db
      .insert(orders)
      .values([
        order('113-0000004-0000004', '2026-03-04', 'shipped', 'www.amazon.co.uk'),
        order('113-0000003-0000003', '2026-03-03', 'delivered', null),
        order('113-0000002-0000002', '2026-03-02', 'cancelled', 'www.evil.example'),
        order('113-0000001-0000001', '2026-03-01', 'delivered', 'www.amazon.com'),
      ])
    await fake.ctx.db
      .insert(lines)
      .values([
        browserLine('113-0000004-0000004', 'B0EXAMPLE1', 'Example Oat Drink 1 L'),
        browserLine('113-0000004-0000004', 'B0EXAMPLE2', 'Example Phone Stand'),
        browserLine('113-0000003-0000003', 'B0EXAMPLE1', 'Example Oat Drink 1 L'),
        browserLine('113-0000002-0000002', 'B0EXAMPLE3', 'Example Dish Soap'),
        browserLine('113-0000001-0000001', 'B0EXAMPLE2', 'Example Phone Stand'),
      ])
    return fake
  }
  const ids = (out: { orders: { orderId: string }[] }) => out.orders.map((o) => o.orderId)

  it('groups lines by order, newest first, and filters by status and by word', async () => {
    const fake = await seeded()
    const all = await run(orderList, {}, fake.ctx)
    expect(ids(all)).toEqual([
      '113-0000004-0000004',
      '113-0000003-0000003',
      '113-0000002-0000002',
      '113-0000001-0000001',
    ])
    expect(all.orders[0]?.items.map((i) => i.name)).toEqual([
      'Example Oat Drink 1 L',
      'Example Phone Stand',
    ])
    expect(all.orders[0]?.total).toEqual({ minor: 499, currency: 'USD' })
    expect(ids(await run(orderList, { status: 'arriving' }, fake.ctx))).toEqual([
      '113-0000004-0000004',
    ])
    expect(ids(await run(orderList, { status: 'delivered' }, fake.ctx))).toEqual([
      '113-0000003-0000003',
      '113-0000001-0000001',
    ])
    expect(ids(await run(orderList, { status: 'cancelled' }, fake.ctx))).toEqual([
      '113-0000002-0000002',
    ])
    expect(ids(await run(orderList, { query: 'phone' }, fake.ctx))).toEqual([
      '113-0000004-0000004',
      '113-0000001-0000001',
    ])
  })

  it('pages by the last order shown, and links only to an allowed Amazon host', async () => {
    const fake = await seeded()
    const first = await run(orderList, { limit: 2 }, fake.ctx)
    expect(ids(first)).toEqual(['113-0000004-0000004', '113-0000003-0000003'])
    expect(first.more).toBe(true)
    const before = first.orders.at(-1)?.orderedAt ?? ''
    const second = await run(orderList, { limit: 2, before }, fake.ctx)
    expect(ids(second)).toEqual(['113-0000002-0000002', '113-0000001-0000001'])
    expect(second.more).toBe(false)
    const hosts = [...first.orders, ...second.orders].map((o) => new URL(o.url ?? '').host)
    expect(hosts).toEqual([
      'www.amazon.co.uk',
      'www.amazon.com',
      'www.amazon.com',
      'www.amazon.com',
    ])
  })

  it('pages past orders placed at the same time as the last one shown', async () => {
    // A read of Amazon's pages gives every order of a day one time: two read, one not read.
    const fake = home()
    await fake.ctx.db
      .insert(orders)
      .values([
        browserOrder('113-0000005-0000005', 'delivered', null),
        browserOrder('113-0000007-0000007', 'delivered', null),
      ])
    await fake.ctx.db.insert(unread).values({
      orderId: '113-0000006-0000006',
      orderedAt: T,
      day: '2026-03-01',
      store: null,
      reason: 'no-items',
      seenAt: T,
      createdAt: T,
      updatedAt: T,
    })
    const first = await run(orderList, { limit: 2 }, fake.ctx)
    expect(ids(first)).toEqual(['113-0000005-0000005', '113-0000006-0000006'])
    expect(first.more).toBe(true)
    const last = first.orders.at(-1)
    const second = await run(
      orderList,
      { limit: 2, before: last?.orderedAt, beforeId: last?.orderId },
      fake.ctx,
    )
    expect(ids(second)).toEqual(['113-0000007-0000007'])
    expect(second.more).toBe(false)
  })
})
