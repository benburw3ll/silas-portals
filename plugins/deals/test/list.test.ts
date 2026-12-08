// A list of things priced and looked up (#982): deals.compare from hunts and receipts, never the
// purchases Amazon's orders noted (ADR-0091); deals.findMany within today's budget, with no
// message per hunt; and a todo.itemBought event noted as a purchase. Fake clock, fake AI and
// synthetic items only.
import type { ListenerEvent, PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { compare, findMany, type Offer } from '../contract.ts'
import { huntCeilingUsd } from '../server/budget.ts'
import { dealsPlugin } from '../server/index.ts'
import { items, purchases } from '../server/schema.ts'
import { findItem, itemKey, notePurchase } from '../server/staples.ts'
import { queueHunt, saveHunt, startHunt } from '../server/store.ts'
import { OFFER_EXTRAS } from './defaults.ts'

const T0 = Date.parse('2026-03-02T09:00:00.000Z')
const DAY = 86_400_000
const iso = (ms: number) => new Date(ms).toISOString()
const plugin = dealsPlugin({
  runHunt: () =>
    Promise.resolve({
      summary: 'Two stores.',
      offers: [],
      product: null,
      searches: 1,
      costUsd: 0,
      checks: { coupons: true, pages: 0 },
    }),
  fitsHunt: () => Promise.resolve({ ok: true }),
})

let db: PluginDb
const usd = (minor: number) => ({ minor, currency: 'USD' })
const at = (ms: number, calls?: Record<string, (input: unknown) => unknown>) =>
  fakeContext({ now: new Date(ms), db, ...(calls === undefined ? {} : { calls }) })

const priced = (out: unknown) => compare.output.parse(out)
const action = (contract: unknown) => {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error('no such action')
  return found
}

function offer(huntId: string, store: string, minor: number, seenAt: string): Offer {
  return {
    id: randomUUID(),
    huntId,
    kind: 'same',
    title: 'Zorbulon oat drink 1 L',
    store,
    url: 'https://example.test/store-b/zorbulon',
    price: usd(minor),
    shipping: null,
    coupon: null,
    size: null,
    landed: usd(minor),
    unitPrice: null,
    savings: null,
    savingsPct: null,
    quality: 'same',
    why: 'The same product.',
    confidence: 90,
    seenAt,
    ...OFFER_EXTRAS,
  }
}

/**
 * An order line the retired Amazon portal noted, cheaper and newer than the rest, kept unread
 * (ADR-0091); with no itemId, on an item only Amazon's orders taught.
 */
async function amazonLine(name: string, minor: number, itemId?: string) {
  const id = itemId ?? randomUUID()
  const when = iso(T0 + 60_000)
  if (itemId === undefined) {
    await db.insert(items).values({
      id,
      name,
      key: itemKey(name),
      store: 'Amazon',
      lastPriceMinor: minor,
      currency: 'USD',
      bought: 1,
      lastBoughtAt: when,
      source: 'amazon',
      createdAt: when,
      updatedAt: when,
    })
  }
  await db.insert(purchases).values({
    id: randomUUID(),
    itemId: id,
    store: 'Amazon',
    priceMinor: minor,
    currency: 'USD',
    boughtAt: when,
    day: when.slice(0, 10),
    source: 'amazon',
    createdAt: when,
    updatedAt: when,
  })
}

/** A receipt price and a finished hunt's find for one thing, a receipt price for another. */
async function seed() {
  const { ctx } = at(T0)
  const item = await notePurchase(
    {
      name: 'Zorbulon oat drink',
      store: 'Store A',
      price: usd(349),
      boughtAt: iso(T0),
      source: 'receipt',
    },
    ctx,
  )
  await notePurchase(
    {
      name: 'Quibble soap',
      store: 'Store A',
      price: usd(199),
      boughtAt: iso(T0),
      source: 'receipt',
    },
    ctx,
  )
  const hunt = await queueHunt(
    {
      query: 'Zorbulon oat drink',
      baseline: { price: null, store: null, size: null },
      depth: 'quick',
      generics: true,
      askedVia: 'silas',
      itemId: item.id,
    },
    ctx,
  )
  await startHunt(hunt.id, ctx)
  const found = offer(hunt.id, 'Store B', 299, iso(T0))
  await saveHunt(
    hunt.id,
    {
      summary: 'One store.',
      searches: 1,
      costUsd: 0,
      offers: [found],
      checks: { coupons: true, pages: 0, leftOut: 0 },
    },
    ctx,
  )
  return item.id
}

beforeEach(() => {
  db = testDb(plugin.migrations)
})

const LIST = {
  items: [
    { name: 'Zorbulon oat drink', quantity: 2 },
    { name: 'Plimbo crackers', quantity: 1 },
    { name: 'Quibble soap', quantity: 1 },
  ],
}

describe('deals.compare', () => {
  it("answers the lowest of the hunt and receipt prices, never an Amazon order's, and totals by store", async () => {
    const zorbulon = await seed()
    await amazonLine('Zorbulon oat drink', 279, zorbulon)
    await amazonLine('Plimbo crackers', 150)
    const { ctx, called } = at(T0)
    const out = priced(await action(compare).run(LIST, ctx))
    expect(out.items[0]).toMatchObject({
      cheapest: { store: 'Store B', source: 'hunt', landed: usd(299) },
      fresh: true,
      hunt: null,
    })
    expect(out.items[0]?.others).toMatchObject([
      { store: 'Store A', source: 'purchase', landed: usd(349) },
    ])
    // A thing only Amazon's orders taught has no price, and no item.
    expect(out.items[1]).toMatchObject({ itemId: null, cheapest: null, fresh: false })
    expect(out.stores).toEqual([
      { store: 'Store A', names: ['Quibble soap'], totals: [usd(199)] },
      { store: 'Store B', names: ['Zorbulon oat drink'], totals: [usd(598)] },
    ])
    expect(called).toEqual([])
    // Eight days on, no price is fresh.
    const later = priced(await action(compare).run(LIST, at(T0 + 8 * DAY).ctx))
    expect(later.items.map((i) => i.fresh)).toEqual([false, false, false])
  })
})

describe('deals.findMany', () => {
  it('skips fresh and running names, queues what fits today, and sends no message per hunt', async () => {
    await seed()
    const running = await queueHunt(
      {
        query: 'Wibble jam',
        baseline: { price: null, store: null, size: null },
        depth: 'quick',
        generics: true,
        askedVia: 'silas',
      },
      at(T0).ctx,
    )
    await startHunt(running.id, at(T0).ctx)
    // Room for two quick hunts in what the caps leave Deals today.
    const room = (await huntCeilingUsd(fakeContext().ctx.ai, 'quick', true)) * 2.5
    const {
      ctx,
      job: jobCtx,
      raised,
      emitted,
    } = fakeContext({
      now: new Date(T0),
      db,
      usage: {
        caps: { dailyUsd: 1, monthlyUsd: 15, totalUsd: null, callerDailyUsd: room, warnPct: 80 },
      },
    })
    const out = (await action(findMany).run(
      {
        items: ['Zorbulon oat drink', 'Wibble jam', 'apples', 'bread', 'rice', 'tea', 'honey'],
      },
      ctx,
    )) as { queued: { name: string }[]; skipped: unknown[]; note: string }
    expect(out.queued.map((q) => q.name)).toEqual(['apples', 'bread'])
    expect(out.skipped).toEqual([
      { name: 'Zorbulon oat drink', why: 'fresh' },
      { name: 'Wibble jam', why: 'running' },
      { name: 'rice', why: 'budget' },
      { name: 'tea', why: 'budget' },
      { name: 'honey', why: 'budget' },
    ])
    expect(out.note).toBe("Looking up 2 of 5; the other 3 wait for tomorrow's budget.")

    // The queued look-up runs: deals.huntDone goes out, and no deals.found message.
    const job = plugin.jobs.find((j) => j.name === 'deals.runHunts')
    await job?.run(jobCtx)
    expect(emitted.some((e) => e.topic === 'deals.huntDone')).toBe(true)
    expect(raised.filter((r) => r.alert === 'deals.found')).toEqual([])
  })

  it('counts the hunts already waiting to run against today’s room', async () => {
    await queueHunt(
      {
        query: 'Wibble jam',
        baseline: { price: null, store: null, size: null },
        depth: 'quick',
        generics: true,
        askedVia: 'widget',
      },
      at(T0).ctx,
    )
    const room = (await huntCeilingUsd(fakeContext().ctx.ai, 'quick', true)) * 2.5
    const { ctx } = fakeContext({
      now: new Date(T0),
      db,
      usage: {
        caps: { dailyUsd: 1, monthlyUsd: 15, totalUsd: null, callerDailyUsd: room, warnPct: 80 },
      },
    })
    const out = findMany.output.parse(
      await action(findMany).run({ items: ['apples', 'bread'] }, ctx),
    )
    expect(out.queued.map((q) => q.name)).toEqual(['apples'])
    expect(out.skipped).toEqual([{ name: 'bread', why: 'budget' }])
  })
})

describe('a shopping line ticked bought', () => {
  it('notes one purchase for the matching item, once', async () => {
    await notePurchase(
      {
        name: 'oat milk',
        store: 'Store A',
        price: usd(199),
        boughtAt: iso(T0 - 7 * DAY),
        source: 'receipt',
      },
      at(T0).ctx,
    )
    const shopping = {
      'todo.shopping': () => ({
        items: [],
        bought: [
          {
            id: 'line-1',
            name: 'Oat Milk',
            quantity: 2,
            note: '',
            status: 'bought',
            createdAt: iso(T0 - DAY),
            boughtAt: iso(T0),
          },
        ],
      }),
    }
    const listener = plugin.listeners.find((l) => l.topic === 'todo.itemBought')
    const event: ListenerEvent = {
      topic: 'todo.itemBought',
      payload: { itemId: 'line-1', quantity: 2, at: iso(T0) },
      at: iso(T0),
      seq: 1,
    }
    const first = at(T0, shopping)
    await listener?.run(event, first.ctx)
    expect(first.emitted.map((e) => e.topic)).toContain('deals.purchaseNoted')
    await listener?.run(event, at(T0 + 60_000, shopping).ctx)
    const item = await findItem('oat milk', at(T0).ctx)
    expect(item).toMatchObject({ bought: 2, lastBoughtAt: iso(T0), lastPrice: usd(199) })
  })
})
