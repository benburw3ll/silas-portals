// The Amazon sync, with the Amazon portal played by a fake ctx.call and invented order lines.
import { fakeContext, fakeEvent } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { syncAmazon } from '../server/amazon.ts'
import plugin from '../server/index.ts'
import { purchases } from '../server/schema.ts'
import { backfillSizes, listItems, notePurchase } from '../server/staples.ts'

const NOW = new Date('2026-03-10T12:00:00.000Z')

const line = (orderId: string, asin: string, name: string, day: string, status = 'Delivered') => ({
  orderId,
  orderedAt: `${day}T15:00:00.000Z`,
  day,
  asin,
  name,
  quantity: 1,
  unitPrice: { minor: 1299, currency: 'USD' },
  status,
})

describe('the Amazon sync', () => {
  it('notes each order line once and skips cancelled ones', async () => {
    const db = testDb(plugin.migrations)
    const lines = [
      line('order-1', 'B000TEST01', 'Test Brand Trash Bags, 13 Gallon, 90 Count', '2026-03-01'),
      line('order-2', 'B000TEST01', 'Test Brand Trash Bags 13 gal 90 ct', '2026-03-08'),
      line('order-2', 'B000TEST02', 'Sample Lens Wipes', '2026-03-08', 'Cancelled'),
    ]
    const fake = fakeContext({
      now: NOW,
      db,
      calls: { 'amazon.orders': () => ({ lines, total: lines.length }) },
    })

    expect(await syncAmazon(fake.ctx)).toEqual({ added: 2, removed: 0, linked: true })
    expect(await syncAmazon(fake.ctx)).toEqual({ added: 0, removed: 0, linked: true })
    expect(await db.select().from(purchases)).toHaveLength(2)
    expect(fake.called[0]).toEqual({ name: 'amazon.orders', input: { limit: 200 } })
    // The last 90 days again, so a line cancelled since it was noted is seen.
    expect(fake.called[1]).toEqual({
      name: 'amazon.orders',
      input: { since: '2025-12-10', limit: 200 },
    })

    const [bags] = await listItems({ query: 'trash', limit: 5 }, fake.ctx)
    expect(bags).toMatchObject({ bought: 2, store: 'Amazon', source: 'amazon', everyDays: 7 })
  })

  it('takes back a purchase whose order line went from Ordered to Cancelled', async () => {
    const db = testDb(plugin.migrations)
    let lines = [
      {
        ...line('order-1', 'B000TEST01', 'Test Brand Trash Bags', '2026-02-01'),
        unitPrice: { minor: 1199, currency: 'USD' },
      },
      line('order-2', 'B000TEST01', 'Test Brand Trash Bags', '2026-03-05', 'Ordered'),
      line('order-2', 'B000TEST02', 'Sample Lens Wipes', '2026-03-05', 'Ordered'),
      line('order-3', 'B000TEST03', 'Sample Paper Towels', '2026-03-09', 'Shipped'),
    ]
    // Played like the Amazon portal: only the lines on or after `since`.
    const orders = (input: unknown) => {
      const since = (input as { since?: string }).since ?? ''
      const out = lines.filter((l) => l.day >= since)
      return { lines: out, total: out.length }
    }
    const listener = plugin.listeners.find((l) => l.topic === 'amazon.imported')
    if (listener === undefined) throw new Error('no amazon.imported listener')
    const sync = async () => {
      const fake = fakeContext({ now: NOW, db, calls: { 'amazon.orders': orders } })
      await listener.run(
        fakeEvent('amazon.imported', { added: 1, orders: 3, at: NOW.toISOString() }),
        fake.ctx,
      )
      return fake
    }

    const first = await sync()
    expect(first.emitted.map((e) => e.topic)).toContain('deals.updated')
    expect(await db.select().from(purchases)).toHaveLength(4)

    // The cancellation emails: older than the newest noted day, so only the recheck reads them.
    lines = lines.map((l) =>
      l.orderId !== 'order-2'
        ? l
        : { ...l, status: l.asin === 'B000TEST01' ? 'Cancelled' : 'canceled' },
    )
    const second = await sync()
    expect(second.emitted.map((e) => e.topic)).toEqual(['deals.updated'])

    const left = await db.select({ ref: purchases.ref }).from(purchases)
    expect(left.map((p) => p.ref).sort()).toEqual(['order-1:B000TEST01', 'order-3:B000TEST03'])
    const [bags] = await listItems({ query: 'trash', limit: 5 }, second.ctx)
    expect(bags).toMatchObject({
      bought: 1,
      lastBoughtAt: '2026-02-01T15:00:00.000Z',
      everyDays: null,
      lastPrice: { minor: 1199, currency: 'USD' },
    })
    // An item only the cancelled order added is gone.
    expect(await listItems({ query: 'wipes', limit: 5 }, second.ctx)).toEqual([])

    const third = await sync()
    expect(third.emitted).toEqual([])
  })

  it("reads an item's size out of its Amazon title, and fills it in once for older items (#1162)", async () => {
    const db = testDb(plugin.migrations)
    const lines = [line('order-1', 'B000TEST05', 'Example Kibble, 5 lb Bag', '2026-03-01')]
    const fake = fakeContext({
      now: NOW,
      db,
      calls: { 'amazon.orders': () => ({ lines, total: lines.length }) },
    })
    await syncAmazon(fake.ctx)
    const [kibble] = await listItems({ query: 'kibble', limit: 5 }, fake.ctx)
    expect(kibble?.size).toBe('5 lb')

    // Saved before sizes were read: filled in once, then nothing left to fill.
    await notePurchase({ name: 'Example Oat Drink, 6 x 1 L', source: 'amazon' }, fake.ctx)
    expect(await backfillSizes(fake.ctx)).toBe(1)
    expect(await backfillSizes(fake.ctx)).toBe(0)
    const [oat] = await listItems({ query: 'oat drink', limit: 5 }, fake.ctx)
    expect(oat?.size).toBe('6 x 1 L')
  })

  it('answers not linked when core refuses the call', async () => {
    const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    expect(await syncAmazon(fake.ctx)).toEqual({ added: 0, removed: 0, linked: false })
  })
})
