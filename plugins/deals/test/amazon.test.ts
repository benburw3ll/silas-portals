// The Amazon sync, with the Amazon portal played by a fake ctx.call and invented order lines.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { syncAmazon } from '../server/amazon.ts'
import plugin from '../server/index.ts'
import { purchases } from '../server/schema.ts'
import { listItems } from '../server/staples.ts'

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

    expect(await syncAmazon(fake.ctx)).toEqual({ added: 2, linked: true })
    expect(await syncAmazon(fake.ctx)).toEqual({ added: 0, linked: true })
    expect(await db.select().from(purchases)).toHaveLength(2)
    expect(fake.called[0]).toEqual({ name: 'amazon.orders', input: { limit: 200 } })
    expect(fake.called[1]).toEqual({
      name: 'amazon.orders',
      input: { since: '2026-03-08', limit: 200 },
    })

    const [bags] = await listItems({ query: 'trash', limit: 5 }, fake.ctx)
    expect(bags).toMatchObject({ bought: 2, store: 'Amazon', source: 'amazon', everyDays: 7 })
  })

  it('answers not linked when core refuses the call', async () => {
    const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    expect(await syncAmazon(fake.ctx)).toEqual({ added: 0, linked: false })
  })
})
