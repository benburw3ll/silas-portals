// The day's dose total beside the count (#1358): in the status, the history, the graphs, the
// logged event and the daily line, whatever the limit counts; a limit counted in a dose unit; and
// each product's share of a range. Synthetic habits and products, owner's days as UTC days.
import type { ActionContract, PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  addHabit,
  addProduct,
  checkIn,
  dashboard,
  habits,
  history,
  log,
  series,
  updateHabit,
} from '../contract.ts'
import { quitThatPlugin } from '../server/index.ts'
import { limitLine } from '../shared.ts'

const NOW = new Date('2026-03-04T12:00:00.000Z')

function setup() {
  const instance = quitThatPlugin()
  const db = testDb(instance.migrations)
  const make = (now = NOW) => fakeContext({ now, db, owner: { timeZone: 'UTC' } })
  const at = (iso: string) => make(new Date(iso)).ctx
  const call = async <C extends ActionContract>(
    contract: C,
    input: z.input<C['input']>,
    ctx: PluginContext = make().ctx,
  ): Promise<z.output<C['output']>> => {
    const found = instance.actions.find((a) => a.contract.name === contract.name)
    if (found === undefined) throw new Error(contract.name)
    const out = await found.run(contract.input.parse(input), ctx)
    return contract.output.parse(out) as z.output<C['output']>
  }
  return { instance, make, at, call }
}

/** Product A: 500 ml at 160 mg. Product B: one piece at 90 mg. */
const products = async (call: ReturnType<typeof setup>['call'], habit: string) => {
  await call(addProduct, {
    habit,
    name: 'Product A',
    sizeUnit: 'ml',
    sizes: [{ size: 500 }],
    dose: 160,
  })
  await call(addProduct, { habit, name: 'Product B', sizeUnit: 'piece', dose: 90 })
}

describe('the day’s dose total', () => {
  it('stands beside the count in the habits, the history, the graphs and the daily line', async () => {
    const { instance, make, at, call } = setup()
    await call(
      addHabit,
      { name: 'Habit A', amountUnit: 'mg', plan: { startLimit: 5 } },
      at('2026-03-01T09:00:00Z'),
    )
    await call(addHabit, { name: 'Habit B' }, at('2026-03-01T09:00:00Z'))
    await products(call, 'Habit A')
    // Yesterday two of Product B; today one of each.
    for (const t of ['2026-03-03T10:00:00Z', '2026-03-03T11:00:00Z']) {
      await call(log, { habit: 'Habit A', method: 'Product B' }, at(t))
    }
    await call(log, { habit: 'Habit A', method: 'Product B' }, at('2026-03-04T09:00:00Z'))
    await call(log, { habit: 'Habit A', method: 'Product A' }, at('2026-03-04T10:00:00Z'))
    await call(log, { habit: 'Habit B', kind: 'waited' })

    const [a, b] = (await call(habits, {})).habits
    expect([a?.count, a?.total, a?.amount, b?.amount]).toEqual([2, 2, 250, null])
    expect(limitLine(await call(checkIn, { habit: 'Habit A' }))).toMatch(
      /^2 of 5 today · 250 mg · drops to/,
    )
    const h = await call(history, { habit: 'Habit A', from: '2026-03-04' })
    expect([h.habits[0]?.days[0]?.had, h.habits[0]?.days[0]?.amount, h.habits[0]?.amount]).toEqual([
      2, 250, 250,
    ])
    const s = await call(series, { habit: 'Habit A', days: 30 })
    expect([s.days.at(-1)?.had, s.days.at(-1)?.amount]).toEqual([2, 250])
    // Each product's share of the range, largest first.
    expect(s.products.map((p) => [p.name, p.uses, p.amount])).toEqual([
      ['Product B', 3, 270],
      ['Product A', 1, 160],
    ])
    const d = (await call(dashboard, {})).habits[0]
    expect([
      d?.last14Amount?.slice(-2),
      d?.products.map((p) => [p.name, p.dose, p.uses30]),
    ]).toEqual([
      [180, 250],
      [
        ['Product A', 160, 1],
        ['Product B', 90, 3],
      ],
    ])
    expect(await instance.knows?.dailyLine('2026-03-04', make().ctx)).toBe(
      'Logged: Habit A 2 had, 250 mg; Habit B 1 waited out.',
    )
  })

  it('goes on the logged event with the product, and is null for a habit with no unit', async () => {
    const { make, call } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    await call(addHabit, { name: 'Habit B' })
    await products(call, 'Habit A')
    const f = make()
    await call(log, { habit: 'Habit A', method: 'Product A' }, f.ctx)
    await call(log, { habit: 'Habit B' }, f.ctx)
    const [a, b] = f.emitted.filter((e) => e.topic === 'quit-that.logged').map((e) => e.payload)
    const [productA] = (await call(dashboard, {})).habits[0]?.products ?? []
    expect([a, b]).toMatchObject([
      { count: 1, amount: 160, productId: productA?.id },
      { count: 1, amount: null, productId: null },
    ])
    // Tracked only, the reason gives the dose total instead of the count.
    await call(updateHabit, { habit: 'Habit A', plan: { mode: 'track' } })
    expect((await call(checkIn, { habit: 'Habit A' })).reason).toBe('Tracking only: 160 mg today.')
  })

  it('reads a small dose to a thousandth in the check-in, as the body does', async () => {
    const { call } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    await call(updateHabit, { habit: 'Habit A', plan: { mode: 'track' } })
    await call(addProduct, { habit: 'Habit A', name: 'Product C', sizeUnit: 'piece', dose: 0.125 })
    for (let i = 0; i < 3; i++) await call(log, { habit: 'Habit A', method: 'Product C' })
    expect((await call(checkIn, { habit: 'Habit A' })).reason).toBe(
      'Tracking only: 0.375 mg today.',
    )
  })
})

describe('the dose average and its trend (#1366)', () => {
  it('averages the dose totals over avg7’s days, and trends them in the unit while the limit counts uses', async () => {
    const { at, call } = setup()
    await call(
      addHabit,
      { name: 'Habit A', amountUnit: 'mg', plan: { startLimit: 5 } },
      at('2026-02-20T09:00:00Z'),
    )
    // One use a day, Feb 20 to Mar 4, 300 mg falling by 10 a day.
    for (let i = 0; i <= 12; i++) {
      const day = new Date(Date.UTC(2026, 1, 20 + i, 12)).toISOString()
      await call(log, { habit: 'Habit A', amount: 300 - 10 * i }, at(day))
    }
    const [a] = (await call(habits, {})).habits
    // Feb 25 to Mar 3: 250 down to 190.
    expect([a?.avg7, a?.avg7Amount]).toEqual([1, 220])
    const s = await call(series, { habit: 'Habit A', days: 30 })
    expect([s.trend.falling, s.amountTrend?.falling, s.amountTrend?.goal]).toEqual([
      false,
      true,
      null,
    ])
  })
})

describe('a limit counted in a dose unit', () => {
  it('takes a start limit of 400 in steps of 50, refuses one over 100,000, and judges the dose', async () => {
    const { at, call } = setup()
    const plan = { startLimit: 400, stepBy: 50 }
    await call(
      addHabit,
      { name: 'Habit A', amountUnit: 'mg', limitBy: 'amount', plan },
      at('2026-03-01T09:00:00Z'),
    )
    await expect(
      call(addHabit, { name: 'Habit B', plan: { startLimit: 100_001 } }),
    ).rejects.toThrow()
    await products(call, 'Habit A')
    // Mar 2 goes over 400 (480); Mar 3 is at it (160 + 240).
    for (const t of ['2026-03-02T10:00:00Z', '2026-03-02T11:00:00Z', '2026-03-02T12:00:00Z']) {
      await call(log, { habit: 'Habit A', method: 'Product A' }, at(t))
    }
    await call(log, { habit: 'Habit A', method: 'Product A' }, at('2026-03-03T10:00:00Z'))
    await call(log, { habit: 'Habit A', amount: 240 }, at('2026-03-03T11:00:00Z'))
    // Today: one of 160 leaves room for the next default dose; two don't (480 > 400).
    await call(log, { habit: 'Habit A', method: 'Product A' }, at('2026-03-04T09:00:00Z'))
    const one = await call(checkIn, { habit: 'Habit A' })
    expect([one.total, one.plan.limit, one.verdict]).toEqual([160, 400, 'moderation'])
    await call(log, { habit: 'Habit A', method: 'Product A' }, at('2026-03-04T10:00:00Z'))
    expect((await call(checkIn, { habit: 'Habit A' })).verdict).toBe('excessive')
    // Mar 3 at 400 counts; Mar 2 over 400 ends the streak.
    expect((await call(dashboard, {})).habits[0]?.status.streakDays).toBe(1)
  })
})
