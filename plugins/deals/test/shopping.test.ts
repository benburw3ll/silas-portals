// The shopping profile (#1161): deals.shopping keeps what the owner gives, and a hunt's prompts
// carry it, the area only in the searches' prompt. Synthetic stores, a made-up area, fake AI.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { MAX_SHOP_LIST, shopping } from '../contract.ts'
import { dealsPlugin } from '../server/index.ts'
import { searchPrompt, structurePrompt } from '../server/prompts.ts'
import { shopping as profileTable } from '../server/schema.ts'
import { notePurchase } from '../server/staples.ts'
import type { HuntRequest } from '../server/types.ts'

const NOW = new Date('2026-03-04T10:00:00.000Z')

function setup() {
  const asked: HuntRequest[] = []
  const plugin = dealsPlugin({
    runHunt: (req) => {
      asked.push(req)
      return Promise.resolve({
        summary: 'None.',
        offers: [],
        product: null,
        searches: 0,
        costUsd: 0,
        checks: { coupons: true, pages: 0 },
      })
    },
    fitsHunt: () => Promise.resolve({ ok: true }),
  })
  const logged: unknown[] = []
  const log = (obj: object, msg?: string) => logged.push({ obj, msg })
  const fake = fakeContext({
    now: NOW,
    db: testDb(plugin.migrations),
    log: { debug: log, info: log, warn: log, error: log },
  })
  const action = (name: string) => {
    const found = plugin.actions.find((a) => a.contract.name === name)
    if (found === undefined) throw new Error(`no action ${name}`)
    return found
  }
  const run = async (name: string, input: object) => {
    const a = action(name)
    return await a.run(a.contract.input.parse(input), fake.ctx)
  }
  const runJob = async () => {
    const job = plugin.jobs.find((j) => j.name === 'deals.runHunts')
    if (job === undefined) throw new Error('no runHunts job')
    await job.run(fake.job)
  }
  return { asked, logged, action, run, runJob, ctx: fake.ctx }
}

describe('the shopping profile', () => {
  it("saves stores, memberships, pickup, area and wishes, and a hunt's prompt carries them", async () => {
    const { asked, logged, action, run, runJob, ctx } = setup()
    const change = {
      add: {
        stores: ['Example Club', 'Store B'],
        memberships: ['Example Pass'],
        wishes: ['always check Amazon coupons'],
      },
      pickup: true,
      area: 'Example Town',
      store: { name: 'Store B', shops: false },
    }
    expect(await action('deals.shopping').describe?.(shopping.input.parse(change), ctx)).toBe(
      'Change your shopping profile: add Example Club, Store B to your stores; add the membership Example Pass; add the wish "always check Amazon coupons"; pickup is fine; set your area to Example Town; Store B: you don\'t shop there',
    )
    const saved = shopping.output.parse(await run('deals.shopping', change))
    expect(saved.shopping).toMatchObject({
      stores: [
        // Not said: neither ordered before nor never.
        { name: 'Example Club', shops: true, ordered: null },
        { name: 'Store B', shops: false },
      ],
      memberships: ['Example Pass'],
      pickup: true,
      area: 'Example Town',
      wishes: ['always check Amazon coupons'],
    })
    expect(saved.note).toMatch(/^Added Example Club to your stores; /)
    expect(await run('deals.shopping', {})).toEqual({ shopping: saved.shopping, note: '' })
    const said = shopping.output.parse(
      await run('deals.shopping', {
        add: { ordered: ['Store B'] },
        remove: { ordered: ['Example Club'] },
      }),
    )
    expect(said.shopping.stores.map((s) => [s.name, s.ordered])).toEqual([
      ['Example Club', false],
      ['Store B', true],
    ])

    await run('deals.find', { query: 'Example Oats 24 oz' })
    await runJob()
    const req = asked[0]
    if (req === undefined) throw new Error('no hunt ran')
    const search = searchPrompt(req, 'coupons')
    expect(search).toContain('Stores the owner shops at: Example Club.')
    expect(search).toContain("Stores the owner doesn't shop at, reported last: Store B.")
    expect(search).toContain('Memberships the owner holds: Example Pass.')
    expect(search).toContain('Picking an order up at a store is fine')
    expect(search).toContain("The owner's area, for local stores: Example Town.")
    expect(search).toContain('- always check Amazon coupons')
    const structure = structurePrompt(req, [], [])
    expect(structure).toContain('- always check Amazon coupons')
    expect(structure).not.toContain('Example Town')
    // Logs keep counts: no store, wish or area.
    expect(JSON.stringify(logged)).not.toMatch(/Example (Town|Club|Pass)|Store B|coupons/)
  })

  it("fills in a big store's usual minimum only in the currency the home has used", async () => {
    const { run, ctx } = setup()
    const add = async (name: string) =>
      shopping.output
        .parse(await run('deals.shopping', { add: { stores: [name] } }))
        .shopping.stores.find((s) => s.name === name)
    // No currency yet: nothing guessed.
    expect((await add('Walmart'))?.freeDeliveryMin).toBeNull()
    await notePurchase(
      { name: 'Example Oats', price: { minor: 499, currency: 'USD' }, source: 'manual' },
      ctx,
    )
    expect((await add('Chewy'))?.freeDeliveryMin).toEqual({ minor: 4900, currency: 'USD' })
  })

  it('makes room for a new sale by taking out the ones that ended', async () => {
    const { run, ctx } = setup()
    // The most sales a profile keeps, all ended before today (2026-03-04) but the last one.
    const sales = Array.from({ length: MAX_SHOP_LIST }, (_, i) => ({
      name: `Example sale ${String(i + 1)}`,
      from: '2026-01-10',
      to: i === MAX_SHOP_LIST - 1 ? '2026-03-04' : '2026-01-20',
    }))
    await ctx.db.insert(profileTable).values({
      id: 'profile',
      memberships: [],
      wishes: [],
      cashback: [],
      cards: [],
      saleWeeks: sales,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    })
    const out = shopping.output.parse(
      await run('deals.shopping', {
        saleWeek: { name: 'Example spring sale', from: '2026-03-20', to: '2026-03-27' },
      }),
    )
    expect(out.shopping.saleWeeks.map((s) => s.name)).toEqual([
      `Example sale ${String(MAX_SHOP_LIST)}`,
      'Example spring sale',
    ])
    expect(out.note).toBe(
      'Took out 19 sales that ended; the sale "Example spring sale" from 2026-03-20 to 2026-03-27.',
    )
  })
})
