// The shopping list on the server (#980): adding, a name added again, ticking bought, putting
// back and taking off, the todo.itemBought event, and lines kept out of everything the tasks
// feed. Synthetic data only.
import type { PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  Board,
  board,
  History,
  history,
  next,
  Patterns,
  patterns,
  shopAdd,
  shopBought,
  ShopItem,
  Shopping,
  shopping,
  shopRemove,
} from '../contract.ts'
import plugin from '../server/index.ts'

const T0 = Date.parse('2026-03-02T09:00:00.000Z')
let db: PluginDb
const at = (min: number) => fakeContext({ now: new Date(T0 + min * 60_000), db })
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()

const action = (contract: unknown) => {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error('no such action')
  return found
}
const listAt = async (min: number) => Shopping.parse(await action(shopping).run({}, at(min).ctx))
const lines = (items: readonly ShopItem[]) => items.map((i) => [i.name, i.quantity])

beforeEach(() => {
  db = testDb(plugin.migrations)
})

describe('the shopping list', () => {
  it('adds, grows a name already open, ticks bought once, puts back and takes off', async () => {
    const first = at(0)
    await action(shopAdd).run(
      { items: [{ name: 'oat milk' }, { name: 'eggs', quantity: 2 }] },
      first.ctx,
    )
    expect(first.emitted.map((e) => e.topic)).toContain('todo.updated')
    // The same words again, in another case and spacing: one line, more of it.
    const again = await action(shopAdd).run(
      { items: [{ name: ' Oat  MILK ', quantity: 2 }] },
      at(1).ctx,
    )
    expect(again).toMatchObject({ added: [{ name: 'oat milk', quantity: 3 }] })
    expect(lines((await listAt(1)).items)).toEqual([
      ['oat milk', 3],
      ['eggs', 2],
    ])

    const tick = at(2)
    const bought = ShopItem.parse(
      await action(shopBought).run({ name: 'Oat milk', bought: true }, tick.ctx),
    )
    expect(bought).toMatchObject({ status: 'bought', boughtAt: iso(2) })
    expect(tick.emitted.filter((e) => e.topic === 'todo.itemBought')).toEqual([
      { topic: 'todo.itemBought', payload: { itemId: bought.id, quantity: 3, at: iso(2) } },
    ])
    // Ticking it again is ticking once: no second event.
    const twice = at(3)
    await action(shopBought).run({ id: bought.id, bought: true }, twice.ctx)
    expect(twice.emitted.some((e) => e.topic === 'todo.itemBought')).toBe(false)
    const after = await listAt(3)
    expect(lines(after.items)).toEqual([['eggs', 2]])
    expect(lines(after.bought)).toEqual([['oat milk', 3]])

    await action(shopBought).run({ id: bought.id, bought: false }, at(4).ctx)
    const back = await listAt(4)
    expect(lines(back.items)).toEqual([
      ['oat milk', 3],
      ['eggs', 2],
    ])
    expect(back.bought).toEqual([])

    expect(await action(shopRemove).run({ name: 'EGGS' }, at(5).ctx)).toEqual({
      removed: true,
      left: 1,
    })
    expect(await action(shopRemove).run({ name: 'eggs' }, at(6).ctx)).toEqual({
      removed: false,
      left: 1,
    })
    expect(lines((await listAt(6)).items)).toEqual([['oat milk', 3]])
  })

  it('says how many lines are left after a tick, an untick and a removal (#1065)', async () => {
    const { ctx } = at(0)
    await action(shopAdd).run(
      { items: [{ name: 'bread' }, { name: 'apples', quantity: 4 }, { name: 'rice' }] },
      ctx,
    )
    const ticked = shopBought.output.parse(
      await action(shopBought).run({ name: 'bread', bought: true }, at(1).ctx),
    )
    expect(ticked).toMatchObject({ name: 'bread', status: 'bought', left: 2 })
    const back = await action(shopBought).run({ id: ticked.id, bought: false }, at(2).ctx)
    expect(back).toMatchObject({ name: 'bread', status: 'open', left: 3 })
    expect(await action(shopRemove).run({ name: 'rice' }, at(3).ctx)).toEqual({
      removed: true,
      left: 2,
    })
    // Nothing taken off still says what is left.
    expect(await action(shopRemove).run({ name: 'rice' }, at(4).ctx)).toEqual({
      removed: false,
      left: 2,
    })
  })

  it('keeps shopping lines out of the board, the rotation, patterns, history and the daily line', async () => {
    const { ctx } = at(0)
    await action(shopAdd).run({ items: [{ name: 'bread' }, { name: 'apples', quantity: 4 }] }, ctx)
    await action(shopBought).run({ name: 'bread', bought: true }, ctx)

    const b = Board.parse(await action(board).run({}, ctx))
    expect(b.tasks).toEqual([])
    expect(b.next).toEqual([])
    expect(b.areas).toEqual([])
    expect(await action(next).run({}, ctx)).toEqual({ running: null, next: [] })
    const p = Patterns.parse(await action(patterns).run({ days: 28 }, ctx))
    expect(p.totals).toEqual({ blocks: 0, minutes: 0, done: 0 })
    expect(p.byArea).toEqual([])
    const h = History.parse(await action(history).run({ limit: 50 }, ctx))
    expect(h.totals).toMatchObject({ open: 0, doneToday: 0, doneAll: 0, droppedAll: 0 })
    expect(h.tasks).toEqual([])
    expect(await plugin.knows?.dailyLine(ctx.dayOf(), ctx)).toBeNull()
  })
})
