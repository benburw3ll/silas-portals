// What the owner buys: matching, cadence, imports and the hunt queue's order, on a fake clock with
// invented products only.
import { ActionError, type PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { Item } from '../contract.ts'
import plugin, { dealsPlugin } from '../server/index.ts'
import { runNextHunt, sweep, type HuntDeps } from '../server/jobs.ts'
import { hunts, items, purchases } from '../server/schema.ts'
import {
  cadence,
  dueForHunt,
  findItem,
  forgetItem,
  itemCounts,
  itemKey,
  listItems,
  markHunted,
  notePurchase,
  relearn,
  setWatch,
} from '../server/staples.ts'
import type { HuntOutcome, OfferDraft } from '../server/types.ts'

const T0 = new Date('2026-03-02T12:00:00.000Z')
const usd = (minor: number) => ({ minor, currency: 'USD' })
const day = (n: number) => new Date(T0.getTime() + n * 86_400_000)
const ctxAt = (db: PluginDb, n = 0) => fakeContext({ now: day(n), db }).ctx

describe('learning what the owner buys', () => {
  it('folds sizes, punctuation and plurals into one key', () => {
    expect(itemKey('Oat milk 64 fl oz')).toBe('oat milk')
    expect(itemKey('oat milks')).toBe('oat milk')
    expect(itemKey('Paper Towels, 6 x 120 sheets (2-pack)')).toBe('paper towel')
    expect(itemKey('Berries')).toBe(itemKey('berry'))
    expect(cadence(['2026-03-01T09:00:00Z'])).toBeNull()
    // Same-day buys count once; the median of 7, 7 and 10 is 7.
    expect(
      cadence([
        '2026-03-01T09:00:00Z',
        '2026-03-01T18:00:00Z',
        '2026-03-08T09:00:00Z',
        '2026-03-15T09:00:00Z',
        '2026-03-25T09:00:00Z',
      ]),
    ).toBe(7)
  })

  it('finds the same item across names, learns a cadence and skips a repeated ref', async () => {
    const db = testDb(plugin.migrations)
    const money = { minor: 399, currency: 'USD' }
    const first = await notePurchase(
      { name: 'Oat milk 64 fl oz', store: 'Shop A', price: money, source: 'receipt', ref: 'r1' },
      ctxAt(db, 0),
    )
    const second = await notePurchase(
      {
        name: 'oat milks',
        store: 'Shop A',
        price: { minor: 429, currency: 'USD' },
        source: 'chat',
      },
      ctxAt(db, 6),
    )
    const third = await notePurchase(
      { name: 'Oat Milk Unsweetened', store: 'Shop B', source: 'chat' },
      ctxAt(db, 12),
    )
    expect(second.id).toBe(first.id)
    expect(third.id).toBe(first.id)
    expect(Item.parse(third)).toMatchObject({
      bought: 3,
      everyDays: 6,
      store: 'Shop A',
      lastPrice: { minor: 429, currency: 'USD' },
      lastBoughtAt: day(12).toISOString(),
      nextAt: day(18).toISOString(),
      best: null,
    })

    // A re-import of the same receipt line adds nothing.
    const again = await notePurchase(
      { name: 'Oat milk 64 fl oz', price: money, source: 'receipt', ref: 'r1' },
      ctxAt(db, 13),
    )
    expect(again.bought).toBe(3)
    expect(await db.select().from(purchases)).toHaveLength(3)
  })

  it('queues watched items by when they are next bought, then by the oldest hunt', async () => {
    const db = testDb(plugin.migrations)
    const ctx = ctxAt(db, 0)
    // Bought every 10 days: next due at day 20.
    await notePurchase({ name: 'Dish soap', boughtAt: day(0).toISOString(), source: 'chat' }, ctx)
    await notePurchase({ name: 'Dish soap', boughtAt: day(10).toISOString(), source: 'chat' }, ctx)
    // Bought every 3 days: next due at day 13.
    await notePurchase({ name: 'Rye bread', boughtAt: day(7).toISOString(), source: 'chat' }, ctx)
    await notePurchase({ name: 'Rye bread', boughtAt: day(10).toISOString(), source: 'chat' }, ctx)
    const none = { price: null, store: null, size: null, watch: true }
    const soap = await setWatch('dish soaps', none, ctx)
    const bread = await setWatch('rye bread', none, ctx)
    const pens = await setWatch('Gel pens', none, ctx)
    const tape = await setWatch('Packing tape', none, ctx)
    expect(soap.source).toBe('chat')
    expect(pens.source).toBe('manual')
    await markHunted(tape.id, ctxAt(db, 10))
    await markHunted(pens.id, ctxAt(db, 2))

    const due = await dueForHunt(10, ctxAt(db, 14))
    // Tape was hunted 4 days ago: not due. Pens (never known to be bought) come after the
    // items with a next day, and soonest is first.
    expect(due.map((i) => i.id)).toEqual([bread.id, soap.id, pens.id])
    expect(await dueForHunt(1, ctxAt(db, 14))).toHaveLength(1)
    expect(await itemCounts(ctx)).toEqual({ items: 4, watching: 4 })
  })

  it('forgets an item with its purchases and lets go of its hunts', async () => {
    const db = testDb(plugin.migrations)
    const ctx = ctxAt(db, 0)
    const item = await notePurchase({ name: 'Coffee beans 2 lb', source: 'chat' }, ctx)
    const at = day(0).toISOString()
    await db.insert(hunts).values({
      id: 'hunt-1',
      query: 'coffee beans',
      itemId: item.id,
      depth: 'quick',
      status: 'done',
      askedVia: 'widget',
      createdAt: at,
      updatedAt: at,
    })
    expect(await forgetItem(item.id, ctx)).toBe(true)
    expect(await forgetItem(item.id, ctx)).toBe(false)
    expect(await db.select().from(purchases)).toHaveLength(0)
    const [hunt] = await db.select().from(hunts).where(eq(hunts.id, 'hunt-1'))
    expect(hunt?.itemId).toBeNull()
    expect(await itemCounts(ctx)).toEqual({ items: 0, watching: 0 })
  })

  it("keeps what Amazon's orders noted but never reads it (ADR-0091)", async () => {
    const db = testDb(plugin.migrations)
    const ctx = ctxAt(db, 0)
    const at = (n: number) => day(n).toISOString()
    const amazonLine = (itemId: string, n: number, minor: number) =>
      db.insert(purchases).values({
        id: `amazon-${itemId}-${String(n)}`,
        itemId,
        store: 'Amazon',
        priceMinor: minor,
        currency: 'USD',
        boughtAt: at(n),
        day: at(n).slice(0, 10),
        source: 'amazon',
        createdAt: at(n),
        updatedAt: at(n),
      })
    // Only Amazon's orders taught this one.
    await db.insert(items).values({
      id: 'oats',
      name: 'Example Oats',
      key: itemKey('Example Oats'),
      store: 'Amazon',
      lastPriceMinor: 500,
      currency: 'USD',
      bought: 2,
      lastBoughtAt: at(-10),
      everyDays: 30,
      source: 'amazon',
      createdAt: at(-40),
      updatedAt: at(-10),
    })
    await amazonLine('oats', -40, 500)
    await amazonLine('oats', -10, 500)
    // A receipt taught this one; an Amazon order then set its store, price and count.
    const tea = await notePurchase(
      { name: 'Example Tea', store: 'Store A', price: usd(399), source: 'receipt' },
      ctxAt(db, -20),
    )
    await amazonLine(tea.id, -5, 299)
    await db
      .update(items)
      .set({ store: 'Amazon', lastPriceMinor: 299, bought: 2, lastBoughtAt: at(-5) })
      .where(eq(items.id, tea.id))

    expect((await listItems({ limit: 10 }, ctx)).map((i) => i.name)).toEqual(['Example Tea'])
    expect(await itemCounts(ctx)).toEqual({ items: 1, watching: 0 })
    expect(await findItem('Example Oats', ctx)).toBeNull()
    // Both items learn again without Amazon's purchases; a second pass changes nothing.
    expect(await relearn(ctx)).toBe(2)
    expect(await relearn(ctx)).toBe(0)
    expect(await findItem('Example Tea', ctx)).toMatchObject({
      store: 'Store A',
      lastPrice: usd(399),
      bought: 1,
      lastBoughtAt: at(-20),
    })
    // Bought again, the oats are read again, from that purchase alone.
    const oats = await notePurchase(
      { name: 'Example Oats', store: 'Store C', price: usd(450), source: 'receipt' },
      ctx,
    )
    expect(oats).toMatchObject({ id: 'oats', store: 'Store C', lastPrice: usd(450), bought: 1 })
    expect(await itemCounts(ctx)).toEqual({ items: 2, watching: 0 })
    // Nothing was deleted.
    expect(await db.select().from(purchases).where(eq(purchases.source, 'amazon'))).toHaveLength(3)
  })

  it('learns again without Amazon on the first hunt tick after a start, and only then', async () => {
    const db = testDb(plugin.migrations)
    const fake = fakeContext({ now: day(0), db })
    const tea = await notePurchase(
      { name: 'Example Tea', store: 'Store A', price: usd(399), source: 'receipt' },
      ctxAt(db, -20),
    )
    const amazonOrder = async () => {
      await db
        .update(items)
        .set({ store: 'Amazon', lastPriceMinor: 299, bought: 2 })
        .where(eq(items.id, tea.id))
    }
    await db.insert(purchases).values({
      id: 'amazon-tea',
      itemId: tea.id,
      store: 'Amazon',
      priceMinor: 299,
      currency: 'USD',
      boughtAt: day(-5).toISOString(),
      day: day(-5).toISOString().slice(0, 10),
      source: 'amazon',
      createdAt: day(-5).toISOString(),
      updatedAt: day(-5).toISOString(),
    })
    await amazonOrder()
    const started = dealsPlugin()
    const tick = () => started.jobs.find((j) => j.name === 'deals.runHunts')?.run(fake.job)

    await tick()
    expect(await findItem('Example Tea', fake.ctx)).toMatchObject({
      store: 'Store A',
      lastPrice: usd(399),
      bought: 1,
    })
    // The minute after, the tick only runs hunts: nothing learns again until 03:30.
    await amazonOrder()
    await tick()
    expect(await findItem('Example Tea', fake.ctx)).toMatchObject({ store: 'Amazon' })
  })
})

describe('the sweep and the hunts job', () => {
  const cheaperOffer: HuntOutcome = {
    summary: 'Store B has it for less.',
    offers: [
      {
        kind: 'same',
        title: 'Example Oats',
        store: 'Store B',
        url: 'https://store-b.example/p/oats',
        price: usd(300),
        shipping: usd(0),
        coupon: null,
        couponMinor: null,
        size: null,
        quality: 'same',
        why: 'The same oats.',
        confidence: 90,
      },
    ],
    product: null,
    searches: 2,
    costUsd: 0.01,
    checks: { coupons: true, pages: 0 },
  }

  it('stopping a watch cancels its hunt not yet run, and one already running sends no message', async () => {
    const db = testDb(plugin.migrations)
    const fake = fakeContext({ now: day(0), db })
    const watched = { price: usd(500), store: null, size: null, watch: true }
    const oats = await setWatch('Example Oats', watched, fake.ctx)
    let room = false
    let during: (() => Promise<unknown>) | null = null
    let ran = 0
    const deps: HuntDeps = {
      runHunt: async () => {
        ran++
        await during?.()
        return cheaperOffer
      },
      fitsHunt: () =>
        Promise.resolve(room ? { ok: true } : { ok: false, reason: 'The sweep spent its half.' }),
    }
    const unwatch = dealsPlugin().actions.find((a) => a.contract.name === 'deals.watch')
    const stop = async () => {
      await unwatch?.run({ name: 'Example Oats', watch: false }, fake.ctx)
    }
    const sweepHunts = () => db.select().from(hunts).where(eq(hunts.itemId, oats.id))

    // Held for the budget, then the watch stops: the hunt never runs.
    expect(await sweep(fake.ctx)).toBe(1)
    expect(await runNextHunt(deps, fake.ctx)).toBeNull()
    expect((await sweepHunts()).map((h) => h.status)).toEqual(['waiting'])
    await stop()
    room = true
    expect(await runNextHunt(deps, fake.ctx)).toBeNull()
    expect((await sweepHunts()).map((h) => h.status)).toEqual(['cancelled'])

    // Watched again, and stopped while its hunt runs: it finishes, and says nothing.
    await setWatch('Example Oats', watched, fake.ctx)
    expect(await sweep(fake.ctx)).toBe(1)
    during = stop
    expect(await runNextHunt(deps, fake.ctx)).not.toBeNull()
    expect(ran).toBe(1)
    expect(fake.raised).toEqual([])
    expect(fake.emitted.map((e) => e.topic)).not.toContain('deals.cheaperFound')
  })

  it("names the answer's own winner, and stays quiet when it saves less than the limit (SQ-2)", async () => {
    const [base] = cheaperOffer.offers
    if (base === undefined) throw new Error('no offer')
    const find = (store: string, minor: number, over: Partial<OfferDraft> = {}): OfferDraft => ({
      ...base,
      store,
      url: null,
      price: usd(minor),
      ...over,
    })
    const sweepWith = async (offers: OfferDraft[]) => {
      const db = testDb(plugin.migrations)
      const fake = fakeContext({ now: day(0), db })
      await setWatch(
        'Example Oats',
        { price: usd(1000), store: null, size: null, watch: true },
        fake.ctx,
      )
      const deps: HuntDeps = {
        runHunt: () => Promise.resolve({ ...cheaperOffer, offers }),
        fitsHunt: () => Promise.resolve({ ok: true }),
      }
      expect(await sweep(fake.ctx)).toBe(1)
      expect(await runNextHunt(deps, fake.ctx)).not.toBeNull()
      return fake.raised.filter((r) => r.alert === 'deals.cheaper')
    }

    // New at 8% leads a used find at 20% (not past its 15% margin): the answer is 8%, under 10%.
    expect(
      await sweepWith([find('Store A', 920), find('Store B', 800, { condition: 'used' })]),
    ).toEqual([])
    // The winner's fees are unknown: the header says so, as its line does.
    const [raised] = await sweepWith([find('Store A', 880, { shipping: null })])
    expect(raised?.message.text.split('\n')[0]).toBe(
      '**Cheaper:** Example Oats 12% less before fees',
    )
  })

  it('an item whose hunt fails for good waits its week, so the next watched item gets the slot', async () => {
    const db = testDb(plugin.migrations)
    const none = { price: null, store: null, size: null, watch: true }
    const oats = await setWatch('Example Oats', none, ctxAt(db, 0))
    const rice = await setWatch('Example Rice', none, ctxAt(db, 0))
    const deps: HuntDeps = {
      runHunt: (req) =>
        req.query.includes('Oats')
          ? Promise.reject(new ActionError('ai_unavailable', 'Could not reach Claude.', 503))
          : Promise.resolve(cheaperOffer),
      fitsHunt: () => Promise.resolve({ ok: true }),
    }
    for (const n of [0, 1, 2]) {
      const ctx = ctxAt(db, n)
      await sweep(ctx)
      // Two tries each: the second fails for good.
      while ((await runNextHunt(deps, ctx)) !== null);
    }
    const all = await db.select().from(hunts)
    expect(all.filter((h) => h.itemId === oats.id).map((h) => [h.status, h.tries])).toEqual([
      ['failed', 2],
    ])
    expect(all.filter((h) => h.itemId === rice.id).map((h) => h.status)).toEqual(['done'])
  })

  it('a hunt that can never fit the caps fails for good, and the waiting hunt behind it runs', async () => {
    const db = testDb(plugin.migrations)
    const fake = fakeContext({ now: day(0), db })
    const hunt = (id: string, depth: string, hoursAgo: number) => {
      const at = new Date(day(0).getTime() - hoursAgo * 3_600_000).toISOString()
      return {
        id,
        query: `made-up thing ${id}`,
        depth,
        status: 'waiting',
        askedVia: 'silas',
        createdAt: at,
        updatedAt: at,
      }
    }
    // Five deep hunts that can never fit, older than a quick one waiting for an ordinary day.
    await db
      .insert(hunts)
      .values([
        ...[1, 2, 3, 4, 5].map((n) => hunt(`deep-${String(n)}`, 'deep', 10 - n)),
        hunt('quick-1', 'quick', 1),
      ])
    const never =
      "This could cost up to $0.47, more than Deals may spend on it in a day ($0.45), so it can't run."
    const deps: HuntDeps = {
      runHunt: () => Promise.resolve(cheaperOffer),
      fitsHunt: (h) =>
        Promise.resolve(
          h.depth === 'deep' ? { ok: false, reason: never, never: true } : { ok: true },
        ),
    }
    // The first minute fails the five it looked at; the next runs the hunt behind them.
    expect(await runNextHunt(deps, fake.ctx)).toBeNull()
    expect(await runNextHunt(deps, fake.ctx)).toBe('quick-1')
    const rows = await db.select().from(hunts)
    expect(rows.filter((h) => h.depth === 'deep').map((h) => h.status)).toEqual(
      Array(5).fill('failed'),
    )
    expect(rows.find((h) => h.id === 'deep-1')?.error).toBe(
      `${never} Ask for a quick hunt instead.`,
    )
    // The owner hears once, for each hunt they asked for, that it failed.
    const failed = fake.raised.filter((r) => r.message.text.includes('The hunt failed'))
    expect(failed.map((r) => r.key)).toEqual(['deep-1', 'deep-2', 'deep-3', 'deep-4', 'deep-5'])
  })

  it('a hunt that breaks after its search is paid for fails, and its search is not bought again', async () => {
    const db = testDb(plugin.migrations)
    const fake = fakeContext({ now: day(0), db })
    const at = day(0).toISOString()
    await db.insert(hunts).values({
      id: 'hunt-1',
      query: 'Example Oats',
      depth: 'quick',
      status: 'queued',
      askedVia: 'silas',
      createdAt: at,
      updatedAt: at,
    })
    let ran = 0
    const deps: HuntDeps = {
      runHunt: () => {
        ran++
        // An offer with no price stands in for anything that breaks once the search is paid for.
        const [offer] = cheaperOffer.offers
        const broken = { ...cheaperOffer, offers: [{ ...offer, price: undefined }] }
        return Promise.resolve(broken as unknown as HuntOutcome)
      },
      fitsHunt: () => Promise.resolve({ ok: true }),
    }
    await runNextHunt(deps, fake.ctx)
    await runNextHunt(deps, fake.ctx)
    expect(ran).toBe(1)
    expect((await db.select().from(hunts))[0]).toMatchObject({
      status: 'failed',
      error: 'Something went wrong while saving what it found.',
    })
    expect(fake.raised.map((r) => r.message.text)).toEqual([
      expect.stringContaining('The hunt failed'),
    ])
  })

  it.each([
    // The structure step's reply ran out of room after every search was paid for: it would again.
    ['ai_incomplete', 'Claude ran out of room before finishing.', 1],
    // Claude out of reach for a moment: the second try may pass.
    ['ai_unavailable', 'Could not reach Claude.', 2],
  ])(
    'a hunt that fails with %s is tried again only when a second try can pass',
    async (code, message, runs) => {
      const db = testDb(plugin.migrations)
      const fake = fakeContext({ now: day(0), db })
      const at = day(0).toISOString()
      await db.insert(hunts).values({
        id: 'hunt-1',
        query: 'Example Oats',
        depth: 'deep',
        status: 'queued',
        askedVia: 'silas',
        createdAt: at,
        updatedAt: at,
      })
      let ran = 0
      const deps: HuntDeps = {
        runHunt: () => {
          ran++
          return Promise.reject(new ActionError(code, message, 422))
        },
        fitsHunt: () => Promise.resolve({ ok: true }),
      }
      await runNextHunt(deps, fake.ctx)
      await runNextHunt(deps, fake.ctx)
      await runNextHunt(deps, fake.ctx)
      expect(ran).toBe(runs)
      expect((await db.select().from(hunts))[0]).toMatchObject({ status: 'failed', error: message })
      expect(fake.raised.map((r) => r.message.text)).toEqual([
        expect.stringContaining('The hunt failed'),
      ])
    },
  )
})
