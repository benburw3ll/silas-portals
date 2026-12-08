import { ActionError, type ActionImpl, type AiUsageStatus, type PluginDef } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it, vi } from 'vitest'
import { Hunt } from '../contract.ts'
import type * as Money from '../server/money.ts'
import type { HuntOutcome, HuntRequest } from '../server/types.ts'

// The money, budget and habits modules are other lanes' work: plain stand-ins here. What money.ts
// has beyond them (an offer's empty O36 fields) is the real thing.
vi.mock('../server/money.ts', async (importOriginal) => {
  const landed = (d: {
    price: { minor: number; currency: string }
    shipping: { minor: number } | null
    couponMinor: number | null
  }) => ({
    minor: d.price.minor + (d.shipping?.minor ?? 0) - (d.couponMinor ?? 0),
    currency: d.price.currency,
  })
  const savings = (
    b: { price: { minor: number; currency: string } | null },
    l: { minor: number; currency: string },
  ) =>
    b.price === null
      ? null
      : {
          savings: { minor: b.price.minor - l.minor, currency: l.currency },
          pct: ((b.price.minor - l.minor) / b.price.minor) * 100,
        }
  const real = await importOriginal<typeof Money>()
  return {
    ...real,
    toMinor: (n: number) => Math.round(n * 100),
    formatMoney: (m: { minor: number }) => `$${(m.minor / 100).toFixed(2)}`,
    landed,
    unitPrice: () => null,
    savings,
    rankOffers: (
      huntId: string,
      baseline: { price: { minor: number; currency: string } | null },
      drafts: Parameters<typeof landed>[0][],
      seenAt: string,
      newId: () => string,
    ) =>
      drafts
        .map((d) => {
          const end = landed(d)
          const s = savings(baseline, end)
          return {
            ...real.plainExtras(d.price, null),
            ...d,
            couponMinor: undefined,
            id: newId(),
            huntId,
            landed: end,
            unitPrice: null,
            savings: s?.savings ?? null,
            savingsPct: s?.pct ?? null,
            seenAt,
          }
        })
        .sort((a, b) => a.landed.minor - b.landed.minor),
    bestOffer: (offers: { savingsPct: number | null }[], minPct = 0) =>
      offers.find((o) => o.savingsPct !== null && o.savingsPct > 0 && o.savingsPct >= minPct) ??
      null,
  }
})
vi.mock('../server/budget.ts', () => ({
  huntCeilingUsd: () => 0.05,
  budgetOf: (u: AiUsageStatus) => {
    const left = Math.max(0, u.caps.dailyUsd - u.today)
    return {
      todayUsd: u.today,
      leftUsd: left,
      quickHuntsLeft: Math.floor(left / 0.05),
      quickUsd: 0.05,
      deepUsd: 0.23,
    }
  },
  fits: (u: AiUsageStatus, usd: number) =>
    u.today + usd <= u.caps.dailyUsd
      ? { ok: true }
      : { ok: false, reason: 'The daily AI cap is spent.' },
}))
vi.mock('../server/staples.ts', () => ({
  itemCounts: () => Promise.resolve({ items: 0, watching: 0 }),
  markHunted: () => Promise.resolve(),
  listItems: () => Promise.resolve([]),
  setWatch: vi.fn(),
  getItem: vi.fn(),
  notePurchase: vi.fn(),
  forgetItem: vi.fn(),
  dueForHunt: () => Promise.resolve([]),
  relearn: () => Promise.resolve(0),
  sameProductItem: () => Promise.resolve(null),
  backfillSizes: () => Promise.resolve(0),
}))

const { dealsPlugin } = await import('../server/index.ts')

const NOW = new Date('2026-03-04T10:00:00.000Z')

const outcome: HuntOutcome = {
  summary: 'A store brand matches it for less.',
  offers: [
    {
      kind: 'same',
      title: 'Oat bar, 12 pack',
      store: 'Store B',
      url: 'https://b.example/oat',
      price: { minor: 1499, currency: 'USD' },
      shipping: null,
      coupon: null,
      couponMinor: null,
      size: '12 count',
      quality: 'same',
      why: 'The same product.',
      confidence: 80,
    },
    {
      kind: 'generic',
      title: 'Store oat bar, 12 pack',
      store: 'Store A',
      url: 'https://a.example/oat',
      price: { minor: 1099, currency: 'USD' },
      shipping: null,
      coupon: 'SAVE1',
      couponMinor: 100,
      size: '12 count',
      quality: 'equal',
      why: 'The same ingredients.',
      confidence: 70,
    },
  ],
  product: null,
  searches: 3,
  costUsd: 0.01,
  checks: { coupons: true, pages: 1 },
}

function setup(opts: { usage?: Partial<AiUsageStatus>; runHunt?: () => Promise<HuntOutcome> }) {
  const asked: HuntRequest[] = []
  const plugin: PluginDef = dealsPlugin({
    runHunt: (req) => {
      asked.push(req)
      return opts.runHunt?.() ?? Promise.resolve(outcome)
    },
  })
  const fake = fakeContext({
    now: NOW,
    db: testDb(plugin.migrations),
    ...(opts.usage === undefined ? {} : { usage: opts.usage }),
  })
  const action = (name: string): ActionImpl => {
    const found = plugin.actions.find((a) => a.contract.name === name)
    if (found === undefined) throw new Error(`no action ${name}`)
    return found
  }
  const runJob = async () => {
    const job = plugin.jobs.find((j) => j.name === 'deals.runHunts')
    if (job === undefined) throw new Error('no runHunts job')
    await job.run(fake.job)
  }
  const find = async () =>
    Hunt.parse(
      (
        (await action('deals.find').run(
          { query: 'oat bar 12 pack', paid: 12.99, depth: 'quick', generics: true, watch: false },
          fake.ctx,
        )) as { hunt: unknown }
      ).hunt,
    )
  return { plugin, fake, action, runJob, find, asked }
}

describe('deals hunts', () => {
  it('find queues a hunt with what the owner pays, and says the results come by message', async () => {
    const { fake, action } = setup({})
    const out = (await action('deals.find').run(
      { query: 'oat bar 12 pack', paid: 12.99, depth: 'quick', generics: true, watch: false },
      fake.ctx,
    )) as { hunt: unknown; note: string }
    const hunt = Hunt.parse(out.hunt)
    expect(hunt).toMatchObject({
      status: 'queued',
      askedVia: 'silas',
      baseline: { price: { minor: 1299, currency: 'USD' }, store: null, size: null },
      offers: [],
    })
    expect(out.note).toMatch(/by message/)
    // Only what the quick plan runs (#1167).
    expect(out.note).toContain(
      "It searches other stores, coupons and generic versions, then opens the top 3 finds' own pages to confirm price, size and stock.",
    )
    expect(hunt.checks).toEqual({ coupons: false, pages: 0, leftOut: 0, amazon: 'none' })
    expect(fake.emitted.map((e) => e.topic)).toEqual(['deals.updated'])
    expect(fake.asked).toEqual([])
  })

  it('the hunts job runs it to done, ranks its offers, emits huntDone and sends the results', async () => {
    const { fake, action, runJob, find, asked } = setup({})
    const queued = await find()
    await runJob()
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({ id: queued.id, query: 'oat bar 12 pack', avoid: [] })

    const { hunt } = (await action('deals.results').run({ huntId: queued.id }, fake.ctx)) as {
      hunt: unknown
    }
    const done = Hunt.parse(hunt)
    expect(done.status).toBe('done')
    expect(done.offers.map((o) => o.store)).toEqual(['Store A', 'Store B'])
    expect(done.offers[0]?.landed).toEqual({ minor: 999, currency: 'USD' })
    expect(done.best?.store).toBe('Store A')
    expect(done.searches).toBe(3)
    // What it ran is kept with it (#1167).
    expect(done.checks).toEqual({ coupons: true, pages: 1, leftOut: 0, amazon: 'none' })

    const doneEvent = fake.emitted.find((e) => e.topic === 'deals.huntDone')
    expect(doneEvent?.payload).toMatchObject({ huntId: queued.id, offers: 2, found: true })
    const sent = fake.raised.filter((r) => r.alert === 'deals.found')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.key).toBe(queued.id)
    expect(sent[0]?.message.text).toContain('Store A')
    // Watch it is the body's now (#1171): All finds and Search deeper.
    expect(sent[0]?.message.buttons?.[0]?.map((b) => b.id)).toEqual(['all', 'deeper'])
  })

  it('over the budget, a hunt waits and the owner is told once', async () => {
    const { fake, action, runJob, find, asked } = setup({ usage: { today: 1 } })
    const queued = await find()
    await runJob()
    await runJob()
    expect(asked).toEqual([])
    const { hunt } = (await action('deals.results').run({ huntId: queued.id }, fake.ctx)) as {
      hunt: unknown
    }
    expect(Hunt.parse(hunt)).toMatchObject({
      status: 'waiting',
      error: 'The daily AI cap is spent.',
    })
    expect(fake.raised.filter((r) => r.alert === 'deals.found')).toHaveLength(1)
  })

  it('a hunt that fails twice stays failed', async () => {
    const { fake, action, runJob, find } = setup({
      runHunt: () => Promise.reject(new ActionError('ai_unavailable', 'Claude is unavailable.')),
    })
    const queued = await find()
    await runJob()
    await runJob()
    const { hunt } = (await action('deals.results').run({ huntId: queued.id }, fake.ctx)) as {
      hunt: unknown
    }
    expect(Hunt.parse(hunt)).toMatchObject({ status: 'failed', error: 'Claude is unavailable.' })
  })

  it('says a held cancel, forget or rating by what it names, never its id (#1117)', async () => {
    const { fake, action, runJob, find } = setup({})
    const line = async (name: string, input: object) =>
      await action(name).describe?.(input, fake.ctx)
    const hunt = await find()
    expect(await line('deals.cancel', { huntId: hunt.id })).toBe(
      'Stop the hunt for oat bar 12 pack',
    )
    expect(await line('deals.cancel', { huntId: 'gone' })).toBeNull()
    await runJob()
    const done = (await action('deals.results').run({ huntId: hunt.id }, fake.ctx)) as {
      hunt: unknown
    }
    const offer = Hunt.parse(done.hunt).offers.find((o) => o.store === 'Store B')
    expect(
      await line('deals.rate', { offerId: offer?.id, verdict: 'wrong', why: ' wrong size ' }),
    ).toBe('Rate Oat bar, 12 pack at Store B wrong: wrong size')
    const staples = await import('../server/staples.ts')
    vi.mocked(staples.getItem).mockResolvedValueOnce({ name: 'Oat bar' } as never)
    expect(await line('deals.forget', { itemId: 'item-1' })).toBe('Forget Oat bar')
  })

  it('cancel stops a queued hunt, and refuses one that ran', async () => {
    const { fake, action, runJob, find } = setup({})
    const first = await find()
    const out = (await action('deals.cancel').run({ huntId: first.id }, fake.ctx)) as {
      hunt: unknown
    }
    expect(Hunt.parse(out.hunt).status).toBe('cancelled')

    const second = Hunt.parse(
      (
        (await action('deals.find').run(
          { query: 'rice 2 lb', depth: 'quick', generics: true, watch: false },
          fake.ctx,
        )) as { hunt: unknown }
      ).hunt,
    )
    await runJob()
    await expect(action('deals.cancel').run({ huntId: second.id }, fake.ctx)).rejects.toThrow(
      ActionError,
    )
  })
})
