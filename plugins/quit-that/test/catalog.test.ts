// A habit's products for its settings (#1359): the catalog read, with each size's own or scaled
// figure, the effects whoever wrote them and the source, archived ones last; and a restore that
// offers an archived product again. Synthetic habits, products and sources, a fake clock.
import type { ActionContract, PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  addHabit,
  addProduct,
  archiveProduct,
  catalog,
  log,
  products,
  restoreProduct,
} from '../contract.ts'
import { resolve } from '../server/habits.ts'
import { quitThatPlugin } from '../server/index.ts'
import { addProductTo } from '../server/products.ts'

const NOW = new Date('2026-03-04T12:00:00.000Z')

function setup() {
  const instance = quitThatPlugin()
  const db = testDb(instance.migrations)
  const { ctx } = fakeContext({ now: NOW, db, owner: { timeZone: 'UTC' } })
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
  return { ctx, call }
}

describe('the catalog for the settings', () => {
  it('lists each product’s sizes as own or scaled, its effects and source, archived ones last', async () => {
    const { ctx, call } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    const a = await call(addProduct, {
      habit: 'Habit A',
      name: 'Product A',
      sizeUnit: 'ml',
      sizes: [{ size: 500 }, { size: 750, dose: 250 }],
      dose: 160,
      effects: 'Owner notes.',
    })
    await addProductTo(
      ctx,
      await resolve(ctx, 'Habit A'),
      {
        name: 'Product C',
        sizeUnit: 'g',
        sizes: [{ size: 0.1, name: 'session' }],
        potencyPercent: 78,
        effects: 'Sourced text.',
      },
      { basis: 'sourced', title: 'Example title', url: 'https://example.com/c', year: 2025 },
    )
    await call(addProduct, { habit: 'Habit A', name: 'Product B', sizeUnit: 'piece', dose: 90 })
    await call(log, { habit: 'Habit A', method: 'Product A' })
    await call(archiveProduct, { product: 'Product C' })

    const out = await call(catalog, { habit: 'Habit A' })
    expect(out.products.map((p) => [p.name, p.archivedAt])).toEqual([
      ['Product A', null],
      ['Product B', null],
      ['Product C', NOW.toISOString()],
    ])
    const [first, , last] = out.products
    expect([first?.sizes, first?.effects, first?.effectsBy, first?.source, first?.uses30]).toEqual([
      [
        { size: 500, name: null, dose: 160, ownDose: false },
        { size: 750, name: null, dose: 250, ownDose: true },
      ],
      'Owner notes.',
      'owner',
      null,
      1,
    ])
    expect(first?.id).toBe(a.id)
    expect([
      last?.potencyPercent,
      last?.sizes[0]?.dose,
      last?.basis,
      last?.effects,
      last?.effectsBy,
      last?.source,
    ]).toEqual([
      78,
      78,
      'sourced',
      'Sourced text.',
      'sourced',
      { title: 'Example title', year: 2025, url: 'https://example.com/c' },
    ])
  })

  it('restores an archived product, offered again by name', async () => {
    const { call } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    await call(addProduct, { habit: 'Habit A', name: 'Product A', sizeUnit: 'piece', dose: 90 })
    await call(archiveProduct, { product: 'Product A' })
    expect((await call(products, { habit: 'Habit A' })).products).toEqual([])
    const back = await call(restoreProduct, { product: 'product a' })
    expect([back.name, back.archivedAt]).toEqual(['Product A', null])
    expect((await call(products, { habit: 'Habit A' })).products.map((p) => p.name)).toEqual([
      'Product A',
    ])
    await expect(call(restoreProduct, { product: 'Product A' })).rejects.toMatchObject({
      code: 'unknown_product',
    })
  })
})
