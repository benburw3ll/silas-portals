// Quit That's data migrations on a synthetic home from before them: the products migration
// (#1356) makes each habit's presets its products, in order, and links the uses logged with them;
// the plan-mode migration (#1357) keeps every existing habit on its step-down plan.
import type { PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { asc } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { dashboard, Habit, Product, products, updateHabit, updateProduct } from '../contract.ts'
import plugin from '../server/index.ts'
import { entries } from '../server/schema.ts'

/** Sorts after the last migration before the products one, so it seeds the old columns. */
const SEED = '20261117135232_seed'
const AT = '2026-02-20T10:00:00.000Z'
const NOW = new Date('2026-03-03T15:00:00.000Z')

const habit = (id: string, name: string, presets: string, aliases = '[]') =>
  `INSERT INTO quit_that_habits (id, name, aliases, sort, start_limit, goal, step_by, step_every_days, plan_start, benefits, fresh_ai, amount_unit, presets, limit_by, created_at) VALUES ('${id}', '${name}', '${aliases}', 0, 5, 0, 1, 7, '2026-02-20', '[]', 0, 'units', '${presets}', 'amount', '${AT}');`

const entry = (id: number, kind: string, amount: string, method: string) =>
  `INSERT INTO quit_that_entries (id, habit_id, kind, at, day, check_in_id, amount, method, created_at) VALUES (${String(id)}, 'aaaa0001', '${kind}', '2026-03-03T1${String(id)}:00:00.000Z', '2026-03-03', NULL, ${amount}, ${method}, '2026-03-03T1${String(id)}:00:00.000Z');`

const SEED_SQL = [
  habit('aaaa0001', 'Habit A', '[{"name":"Small","amount":1},{"name":"Large","amount":2.5}]'),
  habit('aaaa0002', 'Habit B', '[]'),
  entry(1, 'had', '1', "'Small'"),
  entry(2, 'had', '2.5', "'Large'"),
  entry(3, 'had', 'NULL', 'NULL'),
  entry(4, 'waited', 'NULL', 'NULL'),
  // A preset renamed since: its uses keep their amount and link to nothing.
  entry(5, 'had', '3', "'Gone'"),
].join('\n')

/** Runs `check` on a home seeded before the products migration, then migrated to now. */
async function onOldHome(
  check: (
    run: (contract: { name: string }, input: unknown) => Promise<unknown>,
    ctx: PluginContext,
  ) => Promise<void>,
  seed = SEED_SQL,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'quit-that-migrations-'))
  cpSync(fileURLToPath(new URL('../migrations/', import.meta.url)), dir, { recursive: true })
  mkdirSync(join(dir, SEED))
  writeFileSync(join(dir, SEED, 'migration.sql'), seed)
  try {
    const { ctx } = fakeContext({ now: NOW, db: testDb(pathToFileURL(`${dir}/`)) })
    const run = async (contract: { name: string }, input: unknown) =>
      await plugin.actions.find((a) => a.contract === contract)?.run(input, ctx)
    await check(run, ctx)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('the products migration', () => {
  it('makes each preset a product in order, and keeps every amount while linking the uses', async () => {
    await onOldHome(async (run, ctx) => {
      const a = products.output.parse(await run(products, { habit: 'Habit A' }))
      expect(a.products.map((p) => [p.name, p.sizeUnit, p.sizes, p.basis])).toEqual([
        ['Small', 'piece', [{ size: 1, name: null, dose: 1, ownDose: false }], 'owner'],
        ['Large', 'piece', [{ size: 1, name: null, dose: 2.5, ownDose: false }], 'owner'],
      ])
      expect(a.products.map((p) => p.uses30)).toEqual([1, 1])
      const b = products.output.parse(await run(products, { habit: 'Habit B' }))
      expect(b.products).toEqual([])
      // The habit's presets now read its products, as they read before.
      const d = dashboard.output.parse(await run(dashboard, {}))
      expect(d.habits.find((h) => h.habit.id === 'aaaa0001')?.habit.presets).toEqual([
        { name: 'Small', amount: 1 },
        { name: 'Large', amount: 2.5 },
      ])

      const [small, large] = a.products.map((p) => p.id)
      const rows = await ctx.db.select().from(entries).orderBy(asc(entries.id))
      expect(rows.map((e) => [e.method, e.amount, e.productId, e.size])).toEqual([
        ['Small', 1, small, 1],
        ['Large', 2.5, large, 1],
        [null, null, null, null],
        [null, null, null, null],
        ['Gone', 3, null, null],
      ])
    })
  })
})

describe('names shared since before products (#1356)', () => {
  // Presets were unique within one habit only: Habit C's alias is its own preset's name, and
  // Habit D has a preset of that name too.
  const SHARED = [
    habit('cccc0001', 'Habit C', '[{"name":"Zorb","amount":1}]', '["zorb"]'),
    habit('dddd0001', 'Habit D', '[{"name":"Zorb","amount":2}]'),
  ].join('\n')

  it('never blocks a save with a name the row already holds, and still refuses a new one', async () => {
    await onOldHome(async (run) => {
      const save = { habit: 'cccc0001', name: 'Habit C', aliases: ['zorb'], amountUnit: 'mg' }
      const c = Habit.parse(await run(updateHabit, updateHabit.input.parse(save)))
      expect([c.aliases, c.amountUnit]).toEqual([['zorb'], 'mg'])
      const [d] = products.output.parse(await run(products, { habit: 'Habit D' })).products
      const id = String(d?.id)
      const renamed = await run(
        updateProduct,
        updateProduct.input.parse({ product: id, aliases: ['zd'] }),
      )
      expect(Product.parse(renamed)).toMatchObject({ name: 'Zorb', aliases: ['zd'] })
      await expect(
        run(updateHabit, updateHabit.input.parse({ habit: 'dddd0001', aliases: ['Habit C'] })),
      ).rejects.toMatchObject({ code: 'name_taken' })
    }, SHARED)
  })
})

describe('the plan-mode migration', () => {
  it('reads an existing habit as a step-down plan, its plan unchanged', async () => {
    await onOldHome(async (run) => {
      const d = dashboard.output.parse(await run(dashboard, {}))
      const a = d.habits.find((h) => h.habit.id === 'aaaa0001')
      expect([a?.habit.plan, a?.habit.planStart, a?.status.plan.phase]).toEqual([
        { mode: 'step-down', startLimit: 5, goal: 0, stepBy: 1, stepEveryDays: 7 },
        '2026-02-20',
        'stepping',
      ])
    })
  })
})
