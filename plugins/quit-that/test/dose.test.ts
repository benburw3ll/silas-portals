// Logging a product by name and size (#1360): a known size at once, a potency size by arithmetic,
// a new size on the owner's OK (once, however often it's pressed), the owner's own figure, an
// unknown product queued for a lookup, and a day's wait that expires. Synthetic products, a fake
// clock and no AI.
import type { ActionContract, PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  addHabit,
  addProduct,
  checkIn,
  habits,
  logDose,
  products,
  settleDose,
} from '../contract.ts'
import { confirmDose, doseWords, expireLookups, sizeFromText, sizeWords } from '../server/dose.ts'
import { doseToday } from '../shared.ts'
import { quitThatPlugin } from '../server/index.ts'

const T0 = new Date('2026-03-04T12:00:00.000Z')

function setup() {
  const instance = quitThatPlugin()
  const db = testDb(instance.migrations)
  const make = (now = T0) => fakeContext({ now, db, owner: { timeZone: 'UTC' } })
  const f = make()
  const call = async <C extends ActionContract>(
    contract: C,
    input: z.input<C['input']>,
    ctx: PluginContext = f.ctx,
  ): Promise<z.output<C['output']>> => {
    const found = instance.actions.find((a) => a.contract.name === contract.name)
    if (found === undefined) throw new Error(contract.name)
    const out = await found.run(contract.input.parse(input), ctx)
    return contract.output.parse(out) as z.output<C['output']>
  }
  const press = (key: number, button: string) =>
    confirmDose.onButton({ key: String(key), button: `${button}-${String(key)}` }, f.ctx)
  const count = async () => (await call(checkIn, { habit: 'Habit A' })).count
  return { f, make, call, press, count }
}

/** Habit A in mg with Product A (500 ml at 160 mg, 0.32 mg per ml) and Product C (28 % by g). */
async function seed(call: ReturnType<typeof setup>['call']) {
  await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
  const a = { name: 'Product A', sizeUnit: 'ml', sizes: [{ size: 500 }], dose: 160 }
  await call(addProduct, { habit: 'Habit A', ...a })
  const c = { name: 'Product C', sizeUnit: 'g', sizes: [{ size: 1 }], potencyPercent: 28 }
  await call(addProduct, { habit: 'Habit A', ...c })
}

describe('a size said as text (#1363)', () => {
  it('reads a number with or without its unit as a size, and only other text as a name', () => {
    expect(['12', '12 oz', '12oz', '0.5 g', '1,000', 'session'].map(sizeFromText)).toEqual([
      { size: 12, unit: null },
      { size: 12, unit: 'oz' },
      { size: 12, unit: 'oz' },
      { size: 0.5, unit: 'g' },
      { size: 1000, unit: null },
      null,
    ])
  })

  it('says a small dose or size as it is, not rounded to a tenth, in what the owner confirms', () => {
    expect(doseWords(0.04, 'g')).toBe('0.04 g')
    expect(doseWords(160, 'mg')).toBe('160 mg')
    expect(sizeWords(0.05, 'g', 'session')).toBe('session (0.05 g)')
    expect(sizeWords(1 / 3, 'g', null)).toBe('0.333 g')
  })

  it('logs and looks up by the number, its unit filling sizeUnit, and refuses a unit that disagrees', async () => {
    const { call } = setup()
    await seed(call)
    expect(await call(logDose, { product: 'Product A', size: '500 ml' })).toMatchObject({
      status: 'logged',
      dose: 160,
    })
    expect(await call(logDose, { product: 'Product A', size: '500' })).toMatchObject({
      status: 'logged',
      size: 500,
    })
    await expect(call(logDose, { product: 'Product A', size: '12 oz' })).rejects.toMatchObject({
      code: 'size_unit',
    })
    const looking = await call(logDose, { product: 'Product B', habit: 'Habit A', size: '330 ml' })
    expect(looking).toMatchObject({ status: 'looking', size: 330, sizeUnit: 'ml' })
  })
})

describe('logging a product by name and size', () => {
  it('logs a known size at once, two of them as two entries, and a potency size by arithmetic', async () => {
    const { call } = setup()
    await seed(call)
    const one = await call(logDose, { product: 'product a', size: 500 })
    expect(one).toMatchObject({ status: 'logged', dose: 160, uses: 1, count: 1, amount: 160 })
    const two = await call(logDose, { product: 'Product A', uses: 2 })
    expect(two.status === 'logged' ? [two.entryIds.length, two.count, two.amount] : two).toEqual([
      2, 3, 480,
    ])
    // A size never seen, but a potency in mass units: 0.5 g at 28 % is 140 mg, logged at once.
    const potency = await call(logDose, { product: 'Product C', size: 0.5 })
    expect(potency).toMatchObject({ status: 'logged', dose: 140, count: 4, amount: 620 })
  })

  it('asks for the OK on a new size, logs once however often it is answered, and knows the size after', async () => {
    const { f, call, press, count } = setup()
    await seed(call)
    const asked = await call(logDose, { product: 'Product A', size: 750 })
    expect(asked).toMatchObject({ status: 'confirm', dose: 240, scaledFrom: 500 })
    expect(await count()).toBe(0)
    const id = asked.status === 'confirm' ? asked.lookupId : 0
    expect(f.raised.at(-1)).toMatchObject({
      alert: 'quit-that.confirmDose',
      key: String(id),
      message: { text: '**Product A 750 ml**: 240 mg (scaled from 500 ml). Log it?' },
    })
    expect((await press(id, 'log')).text).toBe('Logged Product A 750 ml: 240 mg.')
    expect((await press(id, 'log')).text).toBe('That one was answered already.')
    // A typed yes racing the press changes nothing either.
    expect((await call(settleDose, { lookup: id, answer: 'log' })).outcome).toBe('unchanged')
    expect(await count()).toBe(1)
    expect(await call(logDose, { product: 'Product A', size: 750 })).toMatchObject({
      status: 'logged',
      dose: 240,
    })
  })

  it('logs the owner’s own figure after Change and saves the size as theirs; Cancel logs nothing', async () => {
    const { call, press, count } = setup()
    await seed(call)
    const asked = await call(logDose, { product: 'Product A', size: 750 })
    const id = asked.status === 'confirm' ? asked.lookupId : 0
    expect((await press(id, 'change')).text).toBe(
      'Reply with the right figure for one 750 ml, in mg.',
    )
    const settled = await call(settleDose, { lookup: id, answer: 'log', dose: 230 })
    expect([settled.outcome, settled.dose, settled.count]).toEqual(['logged', 230, 1])
    const [a] = (await call(products, { habit: 'Habit A' })).products
    expect([a?.basis, a?.sizes.find((s) => s.size === 750)]).toEqual([
      'owner',
      { size: 750, name: null, dose: 230, ownDose: true },
    ])
    const other = await call(logDose, { product: 'Product A', size: 1000 })
    const otherId = other.status === 'confirm' ? other.lookupId : 0
    expect((await press(otherId, 'cancel')).text).toBe('Cancelled: nothing logged.')
    expect(await count()).toBe(1)
  })

  it('queues a lookup for a product the habit doesn’t know, logging nothing, and refuses one with no habit', async () => {
    const { call, count } = setup()
    await seed(call)
    const looking = await call(logDose, {
      product: 'Product B',
      habit: 'Habit A',
      size: 330,
      sizeUnit: 'ml',
    })
    expect(looking).toMatchObject({ status: 'looking', product: 'Product B', size: 330 })
    expect(await count()).toBe(0)
    expect((await call(habits, {})).habits[0]?.lookups).toMatchObject([
      { product: 'Product B', size: 330, sizeUnit: 'ml', dose: null, status: 'queued' },
    ])
    await expect(call(logDose, { product: 'Product B' })).rejects.toMatchObject({
      code: 'habit_needed',
    })
  })

  it('expires a dose that waited over a day and ends its alert', async () => {
    const { f, make, call } = setup()
    await seed(call)
    const asked = await call(logDose, { product: 'Product A', size: 750 })
    const id = asked.status === 'confirm' ? asked.lookupId : 0
    const later = make(new Date(T0.getTime() + 25 * 3_600_000))
    // The same alerts as when it was raised, a day on.
    expect(await expireLookups({ ...later.ctx, alerts: f.ctx.alerts })).toBe(1)
    expect(f.resolved).toEqual([{ alert: 'quit-that.confirmDose', key: String(id), text: null }])
    expect((await call(habits, {}, later.ctx)).habits[0]?.lookups).toEqual([])
    expect((await call(settleDose, { lookup: id, answer: 'log' }, later.ctx)).message).toBe(
      'That one expired: nothing was logged.',
    )
  })
})

describe('doseToday', () => {
  it('says a small dose as it is, to a thousandth, not rounded to a tenth', () => {
    expect(doseToday({ limitBy: 'uses', amountUnit: 'g', amount: 0.04 })).toBe('0.04 g')
    expect(doseToday({ limitBy: 'uses', amountUnit: 'mg', amount: 340 })).toBe('340 mg')
  })
})
