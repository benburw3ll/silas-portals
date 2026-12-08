// The shopping list's prices (#983) with fake deals.compare answers: the mapping from hunts and
// purchases (Amazon is no source, ADR-0091), Deals off, and a deals.huntDone that reads the
// section again. Synthetic data only.
import { ActionError, type PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it } from 'vitest'
import { manifest } from '../manifest.ts'
import { shopAdd, shopLookUp, ShopPrices, shopPrices } from '../contract.ts'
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
/** What a fake deals.compare answers for oat milk (a Store B hunt) and bread (paid at Store A). */
const COMPARED = {
  items: [
    {
      name: 'oat milk',
      quantity: 2,
      itemId: 'item-1',
      cheapest: priced('Store B', 279, 'hunt'),
      others: [priced('Store A', 299, 'purchase')],
      fresh: true,
      hunt: null,
    },
    {
      name: 'bread',
      quantity: 1,
      itemId: null,
      cheapest: priced('Store A', 199, 'purchase'),
      others: [],
      fresh: false,
      hunt: { id: 'hunt-1', status: 'queued' },
    },
  ],
  stores: [
    { store: 'Store A', names: ['bread'], totals: [usd(199)] },
    { store: 'Store B', names: ['oat milk'], totals: [usd(558)] },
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
            store: 'Store B',
            landed: usd(279),
            url: 'https://example.test/hunt',
            source: 'hunt',
            seenAt: SEEN,
          },
          fresh: true,
          looking: false,
        },
        {
          name: 'bread',
          cheapest: { store: 'Store A', source: 'purchase' },
          fresh: false,
          looking: true,
        },
      ],
      stores: [
        { store: 'Store A', count: 1, totals: [usd(199)] },
        { store: 'Store B', count: 1, totals: [usd(558)] },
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

  it('prices the list from hunts and purchases only, and never reaches Amazon (ADR-0091)', async () => {
    expect([...(manifest.uses ?? []), ...(manifest.listens ?? [])]).not.toContainEqual(
      expect.stringMatching(/^amazon\./),
    )
    expect(plugin.actions.map((a) => a.contract.name)).not.toContain('todo.shopToAmazon')
    // A Deals answer still naming Amazon as a source reads as no price, never as a store's.
    const old = {
      ...COMPARED,
      items: [
        { ...COMPARED.items[0], cheapest: priced('Amazon', 249, 'amazon') },
        COMPARED.items[1],
      ],
    }
    const { ctx, called } = ctxWith({ 'deals.compare': () => old })
    const prices = ShopPrices.parse(await action(shopPrices).run({}, ctx))
    expect(prices.lines.map((l) => [l.name, l.cheapest?.source ?? null])).toEqual([
      ['oat milk', null],
      ['bread', 'purchase'],
    ])
    expect(called.map((c) => c.name)).toEqual(['deals.compare'])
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
})
