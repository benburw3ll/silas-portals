// The shopping list's prices (#983) with fake deals.compare and amazon.basketAdd answers: the
// mapping, Deals off, the Amazon basket and a deals.huntDone that reads the section again.
// Synthetic data only.
import { ActionError, type PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it } from 'vitest'
import { shopAdd, shopLookUp, ShopPrices, shopPrices, shopping, shopToAmazon } from '../contract.ts'
import plugin from '../server/index.ts'

const NOW = new Date('2026-03-02T09:00:00.000Z')
const SEEN = '2026-03-01T09:00:00.000Z'
const usd = (minor: number) => ({ minor, currency: 'USD' })
let db: PluginDb

const action = (contract: unknown) => {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error('no such action')
  return found
}
const ctxWith = (calls: Record<string, (input: unknown) => unknown>) =>
  fakeContext({ now: NOW, db, calls })

const priced = (store: string, minor: number, source: string) => ({
  store,
  landed: usd(minor),
  unitPrice: null,
  url: `https://example.test/${source}`,
  source,
  seenAt: SEEN,
})
/** What a fake deals.compare answers for oat milk (cheapest on Amazon) and bread (Store A). */
const COMPARED = {
  items: [
    {
      name: 'oat milk',
      quantity: 2,
      itemId: 'item-1',
      cheapest: priced('Amazon', 279, 'amazon'),
      others: [priced('Store A', 299, 'purchase')],
      fresh: true,
      hunt: null,
    },
    {
      name: 'bread',
      quantity: 1,
      itemId: null,
      cheapest: priced('Store A', 199, 'hunt'),
      others: [],
      fresh: false,
      hunt: { id: 'hunt-1', status: 'queued' },
    },
  ],
  stores: [
    { store: 'Store A', names: ['bread'], totals: [usd(199)] },
    { store: 'Amazon', names: ['oat milk'], totals: [usd(558)] },
  ],
  budget: { todayUsd: 0, leftUsd: 0.3, quickHuntsLeft: 3 },
}

beforeEach(async () => {
  db = testDb(plugin.migrations)
  await action(shopAdd).run(
    { items: [{ name: 'oat milk', quantity: 2 }, { name: 'bread' }] },
    fakeContext({ now: NOW, db }).ctx,
  )
})

describe("the shopping list's prices", () => {
  it('maps what deals.compare answers, and answers available false when Deals is off', async () => {
    const on = ctxWith({ 'deals.compare': () => COMPARED })
    const prices = ShopPrices.parse(await action(shopPrices).run({}, on.ctx))
    expect(on.called).toEqual([
      {
        name: 'deals.compare',
        input: {
          items: [
            { name: 'oat milk', quantity: 2 },
            { name: 'bread', quantity: 1 },
          ],
        },
      },
    ])
    expect(prices).toMatchObject({
      available: true,
      lines: [
        {
          name: 'oat milk',
          quantity: 2,
          cheapest: {
            store: 'Amazon',
            landed: usd(279),
            url: 'https://example.test/amazon',
            source: 'amazon',
            seenAt: SEEN,
          },
          fresh: true,
          looking: false,
        },
        { name: 'bread', cheapest: { store: 'Store A' }, fresh: false, looking: true },
      ],
      stores: [
        { store: 'Store A', count: 1, totals: [usd(199)] },
        { store: 'Amazon', count: 1, totals: [usd(558)] },
      ],
      lookUpsLeft: 3,
    })

    const off = ctxWith({
      'deals.compare': () => {
        throw new ActionError('portal_off', 'Deals is switched off.', 409)
      },
    })
    const none = ShopPrices.parse(await action(shopPrices).run({}, off.ctx))
    expect(none.available).toBe(false)
    expect(none.lines.map((l) => [l.name, l.cheapest])).toEqual([
      ['oat milk', null],
      ['bread', null],
    ])
  })

  it('sends only the lines cheapest on Amazon to its basket, with their quantities', async () => {
    const { ctx, called } = ctxWith({
      'deals.compare': () => COMPARED,
      'amazon.basketAdd': () => ({
        lines: [
          {
            asin: 'B000000001',
            name: 'Zorbulon Oat Drink',
            times: 2,
            units: 2,
            lastAt: SEEN,
            lastPrice: usd(279),
            url: 'https://example.test/amazon',
            quantity: 2,
            query: 'oat milk',
          },
        ],
        unmatched: [],
        basket: { lines: [], units: 2, cartUrl: 'https://example.test/cart' },
      }),
    })
    const out = await action(shopToAmazon).run({}, ctx)
    expect(called.find((c) => c.name === 'amazon.basketAdd')?.input).toEqual({
      items: [{ query: 'oat milk', quantity: 2 }],
    })
    expect(out).toEqual({
      added: [{ name: 'oat milk', quantity: 2 }],
      unmatched: [],
      // Never a link from here: the Amazon cart's confirm is the one gate (#1019).
      cartUrl: null,
    })
  })

  it('asks Deals to look up only the lines with no fresh price and none under way', async () => {
    const stale = {
      ...COMPARED,
      items: [COMPARED.items[0], { ...COMPARED.items[1], fresh: false, hunt: null }],
    }
    const note = 'Looking up 1 thing: the prices show on the list in a few minutes.'
    const { ctx, called, emitted } = ctxWith({
      'deals.compare': () => stale,
      'deals.findMany': () => ({
        queued: [{ name: 'bread', huntId: 'hunt-2' }],
        skipped: [],
        note,
      }),
    })
    expect(await action(shopLookUp).run({}, ctx)).toEqual({ note, queued: 1 })
    expect(called.find((c) => c.name === 'deals.findMany')?.input).toEqual({ items: ['bread'] })
    expect(emitted.map((e) => e.topic)).toContain('todo.updated')

    const off = ctxWith({
      'deals.compare': () => stale,
      'deals.findMany': () => {
        throw new ActionError('portal_off', 'Deals is switched off.', 409)
      },
    })
    await expect(action(shopLookUp).run({}, off.ctx)).rejects.toMatchObject({ code: 'deals_off' })
  })

  it('reads the section again when a Deals look-up ends', async () => {
    const listener = plugin.listeners.find((l) => l.topic === 'deals.huntDone')
    const { ctx, emitted } = fakeContext({ now: NOW, db })
    await listener?.run(
      {
        topic: 'deals.huntDone',
        payload: {
          huntId: 'hunt-1',
          offers: 2,
          found: true,
          savingsPct: 10,
          at: NOW.toISOString(),
        },
        at: NOW.toISOString(),
        seq: 1,
      },
      ctx,
    )
    expect(emitted).toEqual([{ topic: 'todo.updated', payload: { at: NOW.toISOString() } }])
  })

  it('ticks the line an Amazon order holds once the cart sent it, and only once', async () => {
    const listener = plugin.listeners.find((l) => l.topic === 'amazon.ordered')
    const asked: unknown[] = []
    // amazon.order answers the words; the event never carries them.
    const amazon = ctxWith({
      'amazon.order': (input) => {
        asked.push(input)
        return {
          order: {
            orderId: '113-0000001-0000001',
            items: [
              { asin: 'B0EXOAT001', name: 'Example Oat Drink 1 L', asked: 'Oat  Milk' },
              { asin: 'B0EXSOAP01', name: 'Example Dish Soap', asked: null },
            ],
          },
        }
      },
    })
    const event = {
      topic: 'amazon.ordered',
      payload: { orderId: '113-0000001-0000001', items: 2, units: 3, at: NOW.toISOString() },
      at: NOW.toISOString(),
      seq: 1,
    }
    await listener?.run(event, amazon.ctx)
    expect(asked).toEqual([{ orderId: '113-0000001-0000001' }])
    expect(amazon.emitted.filter((e) => e.topic === 'todo.itemBought')).toHaveLength(1)
    const list = await action(shopping).run({}, amazon.ctx)
    expect(list).toMatchObject({ items: [{ name: 'bread' }], bought: [{ name: 'oat milk' }] })
    // The same order again ticks nothing more.
    const again = ctxWith({ 'amazon.order': () => ({ order: { items: [{ asked: 'oat milk' }] } }) })
    await listener?.run({ ...event, seq: 2 }, again.ctx)
    expect(again.emitted.filter((e) => e.topic === 'todo.itemBought')).toEqual([])
  })
})
