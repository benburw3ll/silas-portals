// The Find My items (#1376): one report moves Item A in or out of a named place, a newer one
// replaces the last and an older one changes nothing, nothing is kept while paused, the prune and
// "Delete everything" reach the reports and moves but not the items, and no coordinate leaves the
// portal. Synthetic reports only (Place A at latitude 0, longitude 0); no helper.
import { describe, expect, it } from 'vitest'
import {
  forget,
  items,
  kept,
  removeItem,
  renameItem,
  savePlace,
  setPaused,
  status,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { DERIVED_KEEP_MS, RAW_KEEP_MS } from '../server/index.ts'
import { takeItemReport } from '../server/items.ts'
import { itemChanges, itemReports, items as itemTable } from '../server/schema.ts'
import { fakeLocation } from './fake-helper.ts'
import { home, minutes, T0 } from './home.ts'

const ITEM = 'item-a'
/** About 550 m north of Place A: outside its 150 m. */
const OUTSIDE = 0.005

type Home = ReturnType<typeof home>

/** Place A, and Item A as an import leaves it. */
async function withItem() {
  const h = home({ named: null })
  const placed = await h.call(savePlace, { label: 'Place A', lat: 0, lon: 0, radiusM: 150 })
  const at = T0.toISOString()
  await h.db
    .insert(itemTable)
    .values({ id: ITEM, label: 'Item A', addedAt: at, createdAt: at, updatedAt: at })
  return { h, a: placed.places[0]?.id ?? '' }
}

/** A report made at minute `n`, taken at `now` (minute `n` by default). */
const report = (h: Home, n: number, lat = 0, now = minutes(n)) =>
  takeItemReport(h.at(now), ITEM, fakeLocation(minutes(n), lat))

describe('the Find My items', () => {
  it('stores one row for a report inside Place A and publishes presence.itemAtPlace with both ids', async () => {
    const { h, a } = await withItem()
    expect(await report(h, 0)).toEqual({ kept: true, placeId: a })
    expect(h.emitted).toEqual([
      {
        topic: 'presence.itemAtPlace',
        payload: { itemId: ITEM, placeId: a, at: minutes(0).toISOString() },
      },
      { topic: 'presence.updated', payload: { at: minutes(0).toISOString() } },
    ])
    // A newer report in the same place replaces the row and moves nothing.
    await report(h, 1)
    expect(await h.db.select().from(itemReports)).toHaveLength(1)
    expect(h.emitted).toHaveLength(2)
    expect((await h.call(items, {}, minutes(2))).items).toEqual([
      {
        id: ITEM,
        label: 'Item A',
        last: { kind: 'at', placeId: a, at: minutes(0).toISOString() },
        reportedAt: minutes(1).toISOString(),
        hasKey: false,
      },
    ])
  })

  it('publishes presence.itemLeftPlace for a newer report outside, and an older one changes nothing', async () => {
    const { h, a } = await withItem()
    await report(h, 0)
    h.emitted.length = 0
    expect(await report(h, -1, OUTSIDE, minutes(1))).toEqual({ kept: false, placeId: null })
    expect(h.emitted).toEqual([])
    await report(h, 5, OUTSIDE)
    expect(h.emitted).toContainEqual({
      topic: 'presence.itemLeftPlace',
      payload: { itemId: ITEM, placeId: a, at: minutes(5).toISOString() },
    })
    expect(await h.db.select().from(itemChanges)).toHaveLength(2)
  })

  it('drops a report that comes while paused, unread', async () => {
    const { h } = await withItem()
    await h.call(setPaused, { paused: true })
    expect(await report(h, 0)).toEqual({ kept: false, placeId: null })
    expect(await h.db.select().from(itemReports)).toEqual([])
    expect(h.emitted).toEqual([])
  })

  it('prunes item reports after 24 hours and changes after 400 days, and reads no older report', async () => {
    const { h } = await withItem()
    await report(h, 0)
    const day = RAW_KEEP_MS / 60_000
    await h.run('presence.prune', minutes(day - 1))
    expect((await h.call(kept, {}, minutes(day - 1))).itemReports.count).toBe(1)
    // Past a day it is ignored before the prune runs.
    expect((await h.call(items, {}, minutes(day + 1))).items[0]?.reportedAt).toBeNull()
    await h.run('presence.prune', minutes(day + 1))
    expect(await h.call(kept, {}, minutes(day + 1))).toMatchObject({
      itemReports: { count: 0 },
      itemChanges: { count: 1 },
    })
    const derived = DERIVED_KEEP_MS / 60_000
    await h.run('presence.prune', minutes(derived - 1))
    expect((await h.call(kept, {}, minutes(derived - 1))).itemChanges.count).toBe(1)
    await h.run('presence.prune', minutes(derived + 1))
    expect((await h.call(kept, {}, minutes(derived + 1))).itemChanges.count).toBe(0)
  })

  it('forgets the reports and moves and keeps the items; renames and removes one', async () => {
    const { h } = await withItem()
    await report(h, 0)
    const left = await h.call(forget, {}, minutes(1))
    expect(left).toMatchObject({ itemReports: { count: 0 }, itemChanges: { count: 0 } })
    expect((await h.call(items, {})).items.map((i) => i.label)).toEqual(['Item A'])
    const renamed = await h.call(renameItem, { id: ITEM, label: '  Item B ' })
    expect(renamed.items.map((i) => i.label)).toEqual(['Item B'])
    await report(h, 2)
    expect((await h.call(removeItem, { id: ITEM }, minutes(3))).items).toEqual([])
    expect(await h.db.select().from(itemReports)).toEqual([])
    expect(await h.db.select().from(itemChanges)).toEqual([])
    await expect(h.call(removeItem, { id: ITEM })).rejects.toMatchObject({ code: 'unknown_item' })
  })

  it('lets no coordinate reach an event, a log line or an answer', async () => {
    const { h } = await withItem()
    const odd = 0.00012345
    await report(h, 0, odd)
    await report(h, 5, OUTSIDE)
    const answers = [
      await h.call(items, {}, minutes(6)),
      await h.call(kept, {}, minutes(6)),
      await h.call(status, {}, minutes(6)),
    ]
    expect(h.emitted.map((e) => e.topic)).toContain('presence.itemLeftPlace')
    expect(h.lines.length).toBeGreaterThan(1)
    const everything = JSON.stringify([h.emitted, h.lines, answers])
    for (const value of ['0.00012345', '1.2345e-4', String(OUTSIDE)]) {
      expect(everything).not.toContain(value)
    }
    expect(JSON.stringify([h.emitted, h.lines])).not.toContain('Item A')
  })

  it('keeps the item actions to the owner', () => {
    for (const action of [items, renameItem, removeItem]) {
      expect(action.tool, action.name).toBe(false)
      expect(action.automatable, action.name).toBe(false)
      expect(manifest.master?.may?.[action.name], action.name).toBe('never')
    }
  })
})
