// The items' keys and the poll (#1377): an import keeps the keys only in the secret
// `presence.item-keys` and the names only in presence_items; the poll asks the fake helper on its
// minutes alone, never while paused, signed out or with no key; a report for Item A reaches
// takeItemReport(); and no key leaves the secret. Synthetic keys (fakeKey) and Place A only.
import { describe, expect, it } from 'vitest'
import {
  appleSignIn,
  appleSignOut,
  findMy,
  importItems,
  items,
  kept,
  removeItem,
  savePlace,
  setPaused,
  status,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { ITEM_KEYS_SECRET } from '../server/apple/item-keys.ts'
import {
  changes,
  fixes,
  itemChanges,
  itemReports,
  items as itemTable,
  places,
  settings,
} from '../server/schema.ts'
import { fakeKey, fakeLocation } from './fake-helper.ts'
import { home, minutes } from './home.ts'

// Made up, and put together at run time so no scanner takes them for real ones.
const APPLE_ID = ['someone', 'example.com'].join('@')
const PASSWORD = ['not', 'a', 'real', 'one'].join('-')

type Home = ReturnType<typeof home>

const signIn = (h: Home) =>
  h.call(appleSignIn, { account: 'items', appleId: APPLE_ID, password: PASSWORD })

/** Place A and the items account signed in; no key yet. */
async function ready() {
  const h = home({ named: null })
  const placed = await h.call(savePlace, { label: 'Place A', lat: 0, lon: 0, radiusM: 150 })
  h.helper.needsCode = false
  await signIn(h)
  return { h, a: placed.places[0]?.id ?? '' }
}

const keysOf = (h: Home) =>
  (JSON.parse(h.stored.get(ITEM_KEYS_SECRET) ?? '{"keys":{}}') as { keys: Record<string, unknown> })
    .keys
/** The key material's strings: none may leave the secret. */
const secretsOf = (n: number) => {
  const key = fakeKey(n)
  return [key.privateKey, key.sharedSecret, key.secondarySharedSecret, key.identifier]
}
const poll = (h: Home, n: number) => h.run('presence.itemsPoll', minutes(n))
const asks = (h: Home) => h.helper.count('itemReports')

describe('Find My items from their keys', () => {
  it('stores the keys only in presence.item-keys and the names in presence_items, and answers counts', async () => {
    const { h } = await ready()
    const first = await h.call(importItems, {
      items: [
        // A bell and a right-to-left override: neither reaches the label.
        { name: '‮Item A\u0007', key: fakeKey(1) },
        { name: ' ', key: fakeKey(2) },
      ],
    })
    expect(first).toEqual({ added: 2, updated: 0, held: 2 })
    const rows = await h.db.select().from(itemTable)
    expect(rows.map((r) => r.label).sort()).toEqual(['Item', 'Item A'])
    const idA = rows.find((r) => r.label === 'Item A')?.id ?? ''
    expect(keysOf(h)[idA]).toEqual(fakeKey(1))
    // The same item again, by its identifier: its key is replaced, no row is added.
    const again = await h.call(importItems, {
      items: [{ name: 'Other', key: { ...fakeKey(1), sharedSecret: fakeKey(3).sharedSecret } }],
    })
    expect(again).toEqual({ added: 0, updated: 1, held: 2 })
    expect(await h.db.select().from(itemTable)).toHaveLength(2)
    // No table holds any of it.
    const tables = JSON.stringify(
      await Promise.all(
        [itemTable, itemReports, itemChanges, places, settings, fixes, changes].map((t) =>
          h.db.select().from(t),
        ),
      ),
    )
    for (const value of [...secretsOf(1), ...secretsOf(2), ...secretsOf(3)]) {
      expect(tables).not.toContain(value)
    }
    // Removing an item deletes its key.
    await h.call(removeItem, { id: idA })
    expect(Object.keys(keysOf(h))).toHaveLength(1)
    expect((await h.call(items, {})).items.map((i) => [i.label, i.hasKey])).toEqual([
      ['Item', true],
    ])
  })

  it('asks the fake helper only on its schedule, and never while paused, signed out or with no key', async () => {
    const { h } = await ready()
    await poll(h, 0)
    expect(asks(h)).toBe(0)
    await h.call(importItems, { items: [{ name: 'Item A', key: fakeKey(1) }] })
    await h.call(appleSignOut, { account: 'items' })
    await poll(h, 1)
    await signIn(h)
    await h.call(setPaused, { paused: true })
    await poll(h, 2)
    expect(asks(h)).toBe(0)
    await h.call(setPaused, { paused: false })
    await poll(h, 3)
    expect(asks(h)).toBe(1)
    // Its minutes (20 by default) since the last ask.
    await poll(h, 22)
    expect(asks(h)).toBe(1)
    await poll(h, 23)
    expect(asks(h)).toBe(2)
  })

  it('brings a fake report for Item A to takeItemReport, and presence.itemAtPlace goes out', async () => {
    const { h, a } = await ready()
    await h.call(importItems, { items: [{ name: 'Item A', key: fakeKey(1) }] })
    const id = (await h.call(items, {})).items[0]?.id ?? ''
    h.helper.reports.set(id, fakeLocation(minutes(0)))
    h.helper.aligned.set(id, { at: minutes(0).toISOString(), index: 7 })
    await poll(h, 0)
    expect(h.helper.asked.map((i) => i.id)).toEqual([id])
    expect(h.emitted).toContainEqual({
      topic: 'presence.itemAtPlace',
      payload: { itemId: id, placeId: a, at: minutes(0).toISOString() },
    })
    // Where its key index stands is saved with its key.
    expect(keysOf(h)[id]).toMatchObject({ alignedIndex: 7 })
    expect((await h.call(findMy, {}, minutes(1))).items).toMatchObject({
      state: 'signed_in',
      keys: 1,
      askedAt: minutes(0).toISOString(),
      error: null,
    })
  })

  it('lets no key reach a log line, an event or an answer', async () => {
    const { h } = await ready()
    const answers: unknown[] = [
      await h.call(importItems, {
        items: [
          { name: 'Item A', key: fakeKey(1) },
          { name: 'Item B', key: fakeKey(2) },
        ],
      }),
    ]
    const id = (await h.call(items, {})).items[0]?.id ?? ''
    h.helper.reports.set(id, fakeLocation(minutes(0)))
    await poll(h, 0)
    h.helper.fail = 'apple-failed'
    await poll(h, 20)
    expect(await h.statusOf(minutes(20))).toEqual({
      state: 'failing',
      cause: "Find My didn't answer for the items (apple-failed); the next ask tries again.",
    })
    h.helper.fail = null
    answers.push(
      await h.call(items, {}, minutes(21)),
      await h.call(findMy, {}, minutes(21)),
      await h.call(kept, {}, minutes(21)),
      await h.call(status, {}, minutes(21)),
      await h.call(removeItem, { id }, minutes(21)),
    )
    expect(h.lines.length).toBeGreaterThan(2)
    const everything = JSON.stringify([h.emitted, h.lines, answers])
    for (const value of [...secretsOf(1), ...secretsOf(2)]) {
      expect(everything).not.toContain(value)
    }
  })

  it('keeps the import to the owner', () => {
    expect(importItems.tool).toBe(false)
    expect(importItems.automatable).toBe(false)
    expect(manifest.master?.may?.['presence.importItems']).toBe('never')
  })
})
