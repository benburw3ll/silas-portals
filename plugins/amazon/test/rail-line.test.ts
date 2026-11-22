// Amazon's line on the console's rail (#1037): its own `line` view, from the glance hook core asks.
// The day's line when the day has one; else what is arriving, then the cart, then the last order;
// nothing with nothing held, which core shows as "No data yet". Invented products and ids only.
import { COMPACT_STATE_TEXT, freeLine, LinePayload, sceneOf, type PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { importOrders } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { amazonPlugin } from '../server/index.ts'
import { basket, orders } from '../server/schema.ts'

const NOW = new Date('2026-03-10T12:00:00.000Z')
const T = '2026-03-01T15:00:00.000Z'
const plugin = amazonPlugin()

const home = () => fakeContext({ now: NOW, db: testDb(plugin.migrations) })

/** What the rail reads, as core builds it: the hook's line parsed to its shape, or the free line. */
const railLine = async (ctx: PluginContext) => {
  const raw = await plugin.glance?.('line', ctx)
  return LinePayload.parse(raw ?? freeLine({ state: 'ready' }, null))
}

const CSV = [
  'Website,Order ID,Order Date,Currency,Unit Price,ASIN,Quantity,Order Status,Product Name',
  `Amazon.com,111-0000001-0000001,${T},USD,2.49,B0EXAMPLE1,2,Closed,Example Oat Drink 1 L`,
  '',
].join('\n')

const imported = async (ctx: PluginContext) => {
  const action = plugin.actions.find((a) => a.contract === importOrders)
  await action?.run(importOrders.input.parse({ csv: CSV }), ctx)
}

/** An order a read of Amazon's pages left on the way, expected on `day`. */
const onTheWay = (orderId: string, day: string) => ({
  orderId,
  orderedAt: '2026-03-08T15:00:00.000Z',
  day: '2026-03-08',
  totalMinor: 499,
  currency: 'USD',
  status: 'shipped',
  expectedDay: day,
  deliveredDay: null,
  store: 'www.amazon.com',
  source: 'browser',
  seenAt: T,
  createdAt: T,
  updatedAt: T,
})

describe("Amazon's rail line", () => {
  it('is its own line view, in place of the free one', () => {
    expect(sceneOf(manifest.scene, true).glance).toEqual([
      { id: 'line', label: 'At a glance', shape: 'line' },
    ])
  })

  it('says "No data yet" with nothing held', async () => {
    const fake = home()
    expect(await plugin.glance?.('line', fake.ctx)).toBeNull()
    expect((await railLine(fake.ctx)).state).toBe(COMPACT_STATE_TEXT.empty)
  })

  it('names the last order, the cart, then what is arriving, on a day with nothing', async () => {
    const fake = home()
    await imported(fake.ctx)
    // The day has no order and no delivery: the daily summary's line stays empty.
    expect(await plugin.knows?.dailyLine('2026-03-10', fake.ctx)).toBeNull()
    expect(await railLine(fake.ctx)).toEqual({
      value: 'Last order 9 days ago',
      state: '',
      tone: 'neutral',
    })

    await fake.ctx.db.insert(basket).values({
      asin: 'B0EXAMPLE1',
      name: 'Example Oat Drink 1 L',
      quantity: 2,
      createdAt: T,
      updatedAt: T,
    })
    expect((await railLine(fake.ctx)).value).toBe('Cart: 1 thing')

    await fake.ctx.db.insert(orders).values(onTheWay('112-0000001-0000001', '2026-03-12'))
    expect((await railLine(fake.ctx)).value).toBe('1 order on the way')

    await fake.ctx.db.insert(orders).values(onTheWay('112-0000002-0000002', '2026-03-10'))
    expect((await railLine(fake.ctx)).value).toBe('1 order arriving today')
  })

  it("says the day's own line when the day has one", async () => {
    const fake = home()
    await imported(fake.ctx)
    await fake.ctx.db.insert(orders).values({
      ...onTheWay('112-0000003-0000003', '2026-03-10'),
      status: 'delivered',
      deliveredDay: '2026-03-10',
    })
    expect((await railLine(fake.ctx)).value).toBe('1 order delivered.')
  })
})
