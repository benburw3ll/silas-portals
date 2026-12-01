// Quit That's products (#1356): a dose given directly or from a potency, names unique across
// habits and products, a new dose that leaves or refigures the past, the products tool that never
// carries a source, and the presets and terms read from the products. Synthetic data, a fake clock.
import type { ActionContract, PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  addHabit,
  addProduct,
  dashboard,
  history,
  log,
  products,
  updateProduct,
} from '../contract.ts'
import { resolve } from '../server/habits.ts'
import { quitThatPlugin } from '../server/index.ts'
import { addProductTo } from '../server/products.ts'

const T0 = new Date('2026-03-03T15:00:00.000Z')

function setup() {
  const instance = quitThatPlugin()
  const db = testDb(instance.migrations)
  const make = (now = T0) => fakeContext({ now, db, owner: { timeZone: 'UTC' } })
  const { ctx } = make()
  /** Runs an action as core does: input parsed (defaults applied), output checked. */
  const call = async <C extends ActionContract>(
    contract: C,
    input: z.input<C['input']>,
    at: PluginContext = ctx,
  ): Promise<z.output<C['output']>> => {
    const found = instance.actions.find((a) => a.contract.name === contract.name)
    if (found === undefined) throw new Error(contract.name)
    const out = await found.run(contract.input.parse(input), at)
    return contract.output.parse(out) as z.output<C['output']>
  }
  return { instance, ctx, make, call }
}

/** Product A: 500 ml at 160 mg, so 0.32 mg per ml. */
const PRODUCT_A = { name: 'Product A', sizeUnit: 'ml', sizes: [{ size: 500 }], dose: 160 }

describe('a product’s dose', () => {
  it('is given directly or from its potency, for its default size', async () => {
    const { call } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    await call(addHabit, { name: 'Habit C', amountUnit: 'mg', byPotency: true })
    const a = await call(addProduct, { habit: 'Habit A', ...PRODUCT_A, aliases: ['pa'] })
    expect([a.concentration, a.potencyPercent, a.sizes, a.basis]).toEqual([
      0.32,
      null,
      [{ size: 500, name: null, dose: 160, ownDose: false }],
      'owner',
    ])
    // 78 % of a 0.1 g session, in mg.
    const c = await call(addProduct, {
      habit: 'Habit C',
      name: 'Product C',
      sizeUnit: 'g',
      sizes: [{ size: 0.1, name: 'session' }, { size: 1 }],
      potencyPercent: 78,
    })
    expect(c.sizes.map((s) => [s.name, s.dose])).toEqual([
      ['session', 78],
      [null, 780],
    ])
  })

  it('refuses a potency for a product sized in ml, and a name another habit or product has', async () => {
    const { call } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    await call(addHabit, { name: 'Habit C', amountUnit: 'mg' })
    await call(addProduct, { habit: 'Habit A', ...PRODUCT_A, aliases: ['pa'] })
    const liquid = { habit: 'Habit A', name: 'Product B', sizeUnit: 'ml', potencyPercent: 5 }
    await expect(call(addProduct, liquid)).rejects.toMatchObject({ code: 'potency_needs_mass' })
    for (const name of ['habit c', 'PA']) {
      await expect(
        call(addProduct, { habit: 'Habit C', name, sizeUnit: 'piece', dose: 1 }),
      ).rejects.toMatchObject({ code: 'name_taken' })
    }
    await expect(call(addHabit, { name: 'Product A' })).rejects.toThrow(
      '"Product A" already belongs to Product A (Habit A).',
    )
  })

  it('leaves earlier uses at their dose, unless the new one corrects a mistake', async () => {
    const { call, make } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg', limitBy: 'amount' })
    await call(addProduct, { habit: 'Habit A', ...PRODUCT_A })
    const total = async () =>
      (await call(history, { habit: 'Habit A', from: '2026-03-03' })).habits[0]?.days[0]?.total
    await call(log, { habit: 'Habit A', method: 'Product A' })
    await call(updateProduct, { product: 'Product A', dose: 200 })
    expect(await total()).toBe(160)
    await call(
      log,
      { habit: 'Habit A', method: 'product a' },
      make(new Date('2026-03-03T16:00:00Z')).ctx,
    )
    expect(await total()).toBe(360)
    // A correction: both uses at 500 ml take the new figure.
    await call(updateProduct, { product: 'Product A', dose: 180, fixPast: true })
    expect(await total()).toBe(360)
    const [a] = (await call(products, { habit: 'Habit A' })).products
    expect([a?.sizes[0]?.dose, a?.uses30, a?.lastAt]).toEqual([180, 2, '2026-03-03T16:00:00.000Z'])
  })
})

describe('the products tool', () => {
  it('gives the owner’s own effects, never a looked-up text or its source', async () => {
    const { call, ctx } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    await call(addProduct, { habit: 'Habit A', ...PRODUCT_A, effects: ' Owner notes. ' })
    const source = { title: 'Example title', url: 'https://example.com/b', year: 2025 }
    const b = { name: 'Product B', sizeUnit: 'ml', sizes: [{ size: 330 }], dose: 110 }
    await addProductTo(
      ctx,
      await resolve(ctx, 'Habit A'),
      { ...b, effects: 'Sourced text.' },
      {
        basis: 'sourced',
        ...source,
      },
    )
    const out = await call(products, { habit: 'Habit A' })
    expect(out.products.map((p) => [p.name, p.basis, p.effects])).toEqual([
      ['Product A', 'owner', 'Owner notes.'],
      ['Product B', 'sourced', null],
    ])
    expect(JSON.stringify(out)).not.toMatch(/Sourced text|Example title|example\.com|2025/)
  })
})

describe('presets and terms from the products', () => {
  it('reads the first five products as presets, and gives products’ names and aliases as terms', async () => {
    const { call, ctx, instance } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    for (const n of [1, 2, 3, 4, 5, 6]) {
      await call(addProduct, {
        habit: 'Habit A',
        name: `Product ${String(n)}`,
        sizeUnit: 'piece',
        dose: n * 10,
      })
    }
    await call(updateProduct, { product: 'Product 6', aliases: ['p6'], sort: 0 })
    const habit = (await call(dashboard, {})).habits[0]?.habit
    expect(habit?.presets).toEqual([
      { name: 'Product 6', amount: 60 },
      { name: 'Product 1', amount: 10 },
      { name: 'Product 2', amount: 20 },
      { name: 'Product 3', amount: 30 },
      { name: 'Product 4', amount: 40 },
    ])
    const terms = await instance.terms?.(ctx)
    expect(terms).toEqual(expect.arrayContaining(['Habit A', 'Product 6', 'p6', 'Product 5']))
  })
})
