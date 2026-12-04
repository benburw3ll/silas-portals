// What Deals learns from the owner's own finds and marks (#1169): a purchase after a hunt beats it
// and reaches the next hunt's prompt, and a find marked wrong counts against its store there.
// Synthetic products, stores and prices; the web hunt is a stand-in that keeps what it was asked.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { bought, find, Hunt, rate, results, shopping } from '../contract.ts'
import { dealsPlugin } from '../server/index.ts'
import { searchPrompt } from '../server/prompts.ts'
import { notePurchase } from '../server/staples.ts'
import type { HuntOutcome, HuntRequest } from '../server/types.ts'

const NOW = new Date('2026-03-04T10:00:00.000Z')
const usd = (minor: number) => ({ minor, currency: 'USD' })

const web: HuntOutcome = {
  summary: 'Store B has it for less.',
  offers: [
    {
      kind: 'same',
      title: 'Example Kibble 5 lb Bag',
      store: 'Store B',
      url: 'https://store-b.example/p/kibble',
      price: usd(2899),
      shipping: usd(0),
      coupon: null,
      couponMinor: null,
      size: '5 lb',
      quality: 'same',
      why: 'The same kibble.',
      confidence: 90,
    },
  ],
  product: null,
  searches: 6,
  costUsd: 0.05,
  checks: { coupons: true, pages: 1 },
}

function setup() {
  const asked: HuntRequest[] = []
  const plugin = dealsPlugin({
    runHunt: (req) => {
      asked.push(req)
      return Promise.resolve(web)
    },
    fitsHunt: () => Promise.resolve({ ok: true }),
  })
  const fake = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
  const run = async (contract: unknown, input: unknown): Promise<Record<string, unknown>> => {
    const a = plugin.actions.find((x) => x.contract === contract)
    if (a === undefined) throw new Error('no such action')
    return (await a.run(input, fake.ctx)) as Record<string, unknown>
  }
  const hunted = async (query = 'Example Kibble') => {
    const queued = Hunt.parse((await run(find, find.input.parse({ query }))).hunt)
    await plugin.jobs.find((j) => j.name === 'deals.runHunts')?.run(fake.job)
    return results.output.parse(await run(results, { huntId: queued.id })).hunt
  }
  return { asked, fake, run, hunted }
}

describe("learning from the owner's own finds", () => {
  it('marks the hunt beaten, counts it against the store, and names the find in the next prompt', async () => {
    const { asked, fake, run, hunted } = setup()
    await notePurchase(
      {
        name: 'Example Kibble 5 lb Bag',
        size: '5 lb',
        store: 'Store A',
        price: usd(3199),
        boughtAt: '2026-02-20T10:00:00.000Z',
        source: 'receipt',
      },
      fake.ctx,
    )
    await run(shopping, shopping.input.parse({ add: { stores: ['Store B'] } }))
    const first = await hunted()

    await run(
      bought,
      bought.input.parse({
        name: 'kibble',
        paid: 27,
        currency: 'USD',
        store: 'Amazon',
        coupon: 'a clip coupon on Amazon',
        huntId: first?.id,
      }),
    )
    await run(rate, { offerId: first?.offers[0]?.id, verdict: 'wrong' })

    const after = results.output.parse(await run(results, { huntId: first?.id })).hunt
    expect(after?.beatenBy).toMatchObject({
      store: 'Amazon',
      price: usd(2700),
      coupon: 'a clip coupon on Amazon',
    })
    const profile = shopping.output.parse(await run(shopping, {})).shopping
    expect(profile.stores.find((s) => s.name === 'Store B')).toMatchObject({ wrong: 1, beaten: 1 })

    await hunted()
    const next = asked.at(-1)
    if (next === undefined) throw new Error('the second hunt never ran')
    const prompt = searchPrompt(next, 'stores')
    expect(prompt).toContain('Amazon, 27.00 USD, with "a clip coupon on Amazon", 2026-03-04')
    expect(prompt).toContain(
      'Stores whose finds were wrong for the owner before; check them twice: Store B.',
    )
  })

  it("finds the hunt a purchase beat by itself when Silas names none, and leaves another item's alone", async () => {
    const { fake, run, hunted } = setup()
    for (const name of ['Example Kibble 5 lb Bag', 'Zorbo Dog Chews 5 lb Bag']) {
      await notePurchase(
        {
          name,
          size: '5 lb',
          store: 'Store A',
          price: usd(3199),
          boughtAt: '2026-02-20T10:00:00.000Z',
          source: 'receipt',
        },
        fake.ctx,
      )
    }
    const kibble = await hunted('Example Kibble')
    const chews = await hunted('Zorbo Dog Chews')

    // The owner's own words only: no hunt id, no size.
    await run(
      bought,
      bought.input.parse({
        name: 'Example Kibble',
        paid: 27,
        currency: 'USD',
        store: 'Amazon',
        coupon: 'a clip coupon',
      }),
    )
    const hunt = async (id: string | undefined) =>
      results.output.parse(await run(results, { huntId: id })).hunt
    expect((await hunt(kibble?.id))?.beatenBy).toMatchObject({ store: 'Amazon', price: usd(2700) })
    expect((await hunt(chews?.id))?.beatenBy).toBeNull()
  })
})
