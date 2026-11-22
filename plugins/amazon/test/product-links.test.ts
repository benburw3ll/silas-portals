// Every product's link (#1036): built by the server from the product id on the store's own host,
// null while no store is known and for an id that isn't one. Invented products and orders only.
import type { ActionContract, PluginContext } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { order, wishes as wishesAction } from '../contract.ts'
import { amazonPlugin } from '../server/index.ts'
import { lines, orders, wishes } from '../server/schema.ts'
import { productLink } from '../server/shop.ts'

const NOW = new Date('2026-03-10T12:00:00.000Z')
const T = '2026-03-01T15:00:00.000Z'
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

/** A wish with candidates to pick from, as a search would leave it. */
const pickWish = (ctx: PluginContext) =>
  ctx.db.insert(wishes).values({
    words: 'phone stand',
    quantity: 1,
    state: 'pick',
    candidates: JSON.stringify([
      {
        asin: 'B0EXSTAND1',
        name: 'Example Phone Stand',
        priceMinor: 1299,
        currency: 'GBP',
        rating: 4.6,
        ratings: 12,
        image: null,
      },
    ]),
    askedVia: 'widget',
    createdAt: T,
    updatedAt: T,
  })

describe('productLink', () => {
  it("is the product's page on the store's own host, and null with no store or a bad id", () => {
    expect(productLink('www.amazon.co.uk', 'B0EXSTAND1')).toBe(
      'https://www.amazon.co.uk/dp/B0EXSTAND1',
    )
    expect(productLink(null, 'B0EXSTAND1')).toBeNull()
    expect(productLink('www.amazon.co.uk', '../gp/cart')).toBeNull()
    expect(productLink('www.amazon.co.uk', 'b0exstand1')).toBeNull()
  })
})

describe('the links the server gives', () => {
  it("gives a candidate its page on the owner's store, and none while no store is known", async () => {
    const none = home()
    await pickWish(none.ctx)
    const [unknown] = (await run(wishesAction, {}, none.ctx)).wishes
    expect(unknown?.candidates.map((c) => c.url)).toEqual([null])

    const picked = home({ wants: { store: 'amazon.co.uk' } })
    await pickWish(picked.ctx)
    const [known] = (await run(wishesAction, {}, picked.ctx)).wishes
    expect(known?.candidates.map((c) => c.url)).toEqual(['https://www.amazon.co.uk/dp/B0EXSTAND1'])
  })

  it("gives an order's products their page on the order's own store", async () => {
    const fake = home()
    const id = '112-0000001-0000001'
    await fake.ctx.db.insert(orders).values({
      orderId: id,
      orderedAt: T,
      day: '2026-03-01',
      totalMinor: 499,
      currency: 'GBP',
      status: 'shipped',
      expectedDay: '2026-03-12',
      deliveredDay: null,
      store: 'www.amazon.co.uk',
      source: 'browser',
      seenAt: T,
      createdAt: T,
      updatedAt: T,
    })
    const line = (asin: string, name: string) => ({
      orderId: id,
      asin,
      name,
      quantity: 1,
      unitPriceMinor: 249,
      currency: 'GBP',
      status: null,
      website: 'Amazon.co.uk',
      orderedAt: T,
      day: '2026-03-01',
      source: 'browser',
      image: null,
      createdAt: T,
      updatedAt: T,
    })
    await fake.ctx.db
      .insert(lines)
      .values([line('B0EXAMPLE1', 'Example Oat Drink 1 L'), line('B0EXAMPLE2', 'Example Mug')])
    const found = (await run(order, { orderId: id }, fake.ctx)).order
    expect(found?.items.map((i) => [i.asin, i.url])).toEqual([
      ['B0EXAMPLE1', 'https://www.amazon.co.uk/dp/B0EXAMPLE1'],
      ['B0EXAMPLE2', 'https://www.amazon.co.uk/dp/B0EXAMPLE2'],
    ])
  })
})
