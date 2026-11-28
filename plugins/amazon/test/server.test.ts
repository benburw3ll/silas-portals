// The server against a synthetic "Your Orders" export: invented products and order ids only.
// Rows have no commas inside fields and ISO dates, so they read the same with any CSV reader;
// prices, quoting and fuzzy matching are the lib's own tests.
import { ActionError, type ActionContract, type PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  basketAdd,
  basketConfirm,
  basketSet,
  importOrders,
  orders,
  overview,
  usual,
} from '../contract.ts'
import plugin, { SET_UP_STEP } from '../server/index.ts'

const NOW = new Date('2026-02-01T12:00:00.000Z')

const HEADER =
  'Website,Order ID,Order Date,Purchase Order Number,Currency,Unit Price,Unit Price Tax,Shipping Charge,Total Discounts,Total Owed,Shipment Item Subtotal,Shipment Item Subtotal Tax,ASIN,Product Condition,Quantity,Payment Instrument Type,Order Status,Shipment Status,Ship Date,Shipping Option,Shipping Address,Billing Address,Carrier Name & Tracking Number,Product Name,Gift Message,Gift Sender Name,Gift Recipient Contact Details,Item Serial Number'

const row = (order: string, date: string, asin: string, quantity: number, name: string) => {
  const values: Record<string, string> = {
    Website: 'Amazon.com',
    'Order ID': order,
    'Order Date': date,
    Currency: 'USD',
    'Unit Price': '3.49',
    ASIN: asin,
    Quantity: String(quantity),
    'Order Status': 'Closed',
    'Product Name': name,
  }
  return HEADER.split(',')
    .map((col) => values[col] ?? 'Not Available')
    .join(',')
}

const CROWNS = 'Example Organic Broccoli Crowns 12 oz'
const FLORETS = 'Example Broccoli Florets Frozen 16 oz'
const OAT = 'Example Oat Milk Original 64 fl oz'

// Crowns are in three orders, florets in one: "broccoli" means the crowns.
const CSV = [
  HEADER,
  row('111-0000001-0000001', '2026-01-01T15:00:00Z', 'B0BROCCO01', 2, CROWNS),
  row('111-0000001-0000001', '2026-01-01T15:00:00Z', 'B0OATMILK1', 1, OAT),
  row('111-0000002-0000002', '2026-01-05T15:00:00Z', 'B0BROCCO01', 3, CROWNS),
  row('111-0000002-0000002', '2026-01-05T15:00:00Z', 'B0BROCCO02', 1, FLORETS),
  row('111-0000003-0000003', '2026-01-09T15:00:00Z', 'B0BROCCO01', 1, CROWNS),
  '',
].join('\r\n')

const run = async <I extends z.ZodType, O extends z.ZodType>(
  contract: ActionContract<I, O>,
  input: z.input<I>,
  ctx: PluginContext,
): Promise<z.output<O>> => {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error(`no action ${contract.name}`)
  return contract.output.parse(await found.run(contract.input.parse(input), ctx))
}

const imported = async () => {
  const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
  await run(importOrders, { csv: CSV }, fake.ctx)
  fake.emitted.length = 0
  return fake
}

describe('amazon on the server', () => {
  it('needs an import first, then is ready (#206)', async () => {
    const { ctx } = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    expect(await plugin.status?.(ctx)).toEqual({ state: 'needs-setup', step: SET_UP_STEP })
    await expect(run(usual, { query: 'broccoli' }, ctx)).rejects.toMatchObject({
      code: 'not_set_up',
    })
    expect((await run(overview, {}, ctx)).basket).toEqual({
      lines: [],
      units: 0,
      cartUrl: null,
      mainCartUrl: 'https://www.amazon.com/gp/cart/view.html',
      estimate: null,
      sentAt: null,
    })
    await run(importOrders, { csv: CSV }, ctx)
    expect(await plugin.status?.(ctx)).toEqual({ state: 'ready' })
  })

  it('imports each order line once, and a second import only refreshes them', async () => {
    const { ctx, emitted } = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    expect(await run(importOrders, { csv: CSV }, ctx)).toEqual({
      added: 5,
      updated: 0,
      skipped: 0,
      orders: 3,
    })
    expect(await run(importOrders, { csv: CSV }, ctx)).toEqual({
      added: 0,
      updated: 5,
      skipped: 0,
      orders: 3,
    })
    expect(emitted.filter((e) => e.topic === 'amazon.imported').map((e) => e.payload)).toEqual([
      { added: 5, orders: 3, at: NOW.toISOString() },
      { added: 0, orders: 3, at: NOW.toISOString() },
    ])
    const crowns = await run(orders, { query: 'crowns' }, ctx)
    expect(crowns.total).toBe(3)
    expect(crowns.lines.map((l) => l.day)).toEqual(['2026-01-09', '2026-01-05', '2026-01-01'])
    await expect(run(importOrders, { csv: 'a,b\n1,2' }, ctx)).rejects.toMatchObject({
      code: 'bad_file',
      status: 400,
    })
  })

  it('puts 5 of the most bought broccoli in the basket; the confirm makes the add-to-cart link', async () => {
    const { ctx, emitted } = await imported()
    const out = await run(
      basketAdd,
      {
        items: [
          { query: 'broccoli', quantity: 5 },
          { query: 'paper towels', quantity: 2 },
        ],
      },
      ctx,
    )
    expect(out.lines.map((l) => [l.asin, l.quantity, l.query])).toEqual([
      ['B0BROCCO01', 5, 'broccoli'],
    ])
    expect(out.lines[0]?.times).toBe(3)
    expect(out.unmatched).toEqual(['paper towels'])
    expect(emitted.map((e) => e.topic)).toEqual(['amazon.basketChanged', 'amazon.updated'])
    expect(out.basket.units).toBe(5)
    // No link until the owner confirms (#1019).
    expect(out.basket.cartUrl).toBeNull()
    expect(out.basket.estimate).toEqual({ minor: 1745, currency: 'USD' })

    // The same product again adds to it, and keeps the words it came from.
    const again = await run(basketAdd, { items: [{ query: 'B0BROCCO01', quantity: 3 }] }, ctx)
    expect(again.basket.lines.map((l) => [l.asin, l.quantity, l.query])).toEqual([
      ['B0BROCCO01', 8, 'broccoli'],
    ])
    const link = new URL((await run(basketConfirm, {}, ctx)).cartUrl ?? '')
    expect(link.searchParams.get('ASIN.1')).toBe('B0BROCCO01')
    expect(link.searchParams.get('Quantity.1')).toBe('8')
  })

  it('takes a line out at 0, and refuses a product never ordered', async () => {
    const { ctx } = await imported()
    await run(basketAdd, { items: [{ query: 'broccoli', quantity: 5 }] }, ctx)
    expect(await run(basketSet, { asin: 'B0BROCCO01', quantity: 0 }, ctx)).toEqual({
      lines: [],
      units: 0,
      cartUrl: null,
      mainCartUrl: 'https://www.amazon.com/gp/cart/view.html',
      estimate: null,
      sentAt: null,
    })
    const set = run(basketSet, { asin: 'B0NOTHING1', quantity: 1 }, ctx)
    await expect(set).rejects.toBeInstanceOf(ActionError)
    await expect(set).rejects.toMatchObject({ code: 'unknown_product', status: 404 })
  })

  it("gives its portal master a daily line of the day's orders", async () => {
    const { ctx } = await imported()
    expect(await plugin.knows?.dailyLine('2026-01-01', ctx)).toBe('Ordered 3 items in 1 order.')
    expect(await plugin.knows?.dailyLine('2026-01-09', ctx)).toBe('Ordered 1 item in 1 order.')
    expect(await plugin.knows?.dailyLine('2026-01-20', ctx)).toBeNull()
  })

  it('answers /amazon with the basket and its confirm, and empties it on "clear"', async () => {
    const empty = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    expect((await plugin.commands[0]?.run('', empty.ctx))?.text).toContain(SET_UP_STEP)

    const { ctx } = await imported()
    await run(basketAdd, { items: [{ query: 'broccoli', quantity: 5 }] }, ctx)
    const reply = await plugin.commands[0]?.run('', ctx)
    expect(reply?.text).toContain(`5x ${CROWNS}`)
    expect(reply?.buttons).toEqual([
      [{ text: 'Confirm and open', command: '/amazon confirm' }],
      [{ text: 'Empty the cart', command: '/amazon clear' }],
    ])

    const cleared = await plugin.commands[0]?.run('clear', ctx)
    expect(cleared?.text).toContain('Emptied the cart.')
    expect(cleared?.text).toContain(`${CROWNS} (3 orders)`)
    expect((await run(overview, {}, ctx)).basket.lines).toEqual([])
  })
})
