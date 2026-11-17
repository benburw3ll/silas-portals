// Places (#509): a location fix from core falls in a named place or none; a live share moves only
// on two agreeing fixes; a place marked home sets home and away; one fix row, gone after a day;
// pause, delete and "what is kept"; and no coordinate leaves the portal. Made-up coordinates near
// latitude 0, longitude 0, and "Place A" and "Place B".
import { describe, expect, it } from 'vitest'
import {
  deletePlace,
  fix,
  forget,
  kept,
  places,
  savePlace,
  setPaused,
  status,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import plugin, { RAW_KEEP_MS } from '../server/index.ts'
import { distanceM, placeOf } from '../server/places.ts'
import { fixes, places as placeTable } from '../server/schema.ts'
import { home, minutes, NAMED } from './home.ts'

/** About 111 m of latitude per 0.001 degree near the equator. */
const A = { lat: 0, lon: 0 }
const B = { lat: 0.01, lon: 0 }
const NEAR_A = { lat: 0.0005, lon: 0 }
const OUTSIDE = { lat: 0.005, lon: 0 }

/** A home with no devices, and Place A (marked home) and Place B, 1.1 km apart. */
async function withPlaces() {
  const h = home({ named: null })
  const a = await h.call(savePlace, { label: 'Place A', ...A, radiusM: 150, home: true })
  const b = await h.call(savePlace, { label: 'Place B', ...B, radiusM: 150 })
  const idOf = (label: string) => {
    const found = b.places.find((p) => p.label === label)?.id
    if (found === undefined) throw new Error('no place')
    return found
  }
  expect(a.places).toHaveLength(1)
  return { h, a: idOf('Place A'), b: idOf('Place B') }
}

const at = (n: number) => minutes(n).toISOString()
const take = (
  h: ReturnType<typeof home>,
  point: { lat: number; lon: number },
  live: boolean,
  n: number,
) => h.call(fix, { ...point, live, at: at(n) }, minutes(n))
const topics = (e: { topic: string }[]) => e.map((x) => x.topic)

describe('places', () => {
  it('measures and picks the nearest place the point is in', () => {
    expect(distanceM(A, NEAR_A)).toBeGreaterThan(50)
    expect(distanceM(A, NEAR_A)).toBeLessThan(60)
    const wide = [
      { id: 'a', ...A, radiusM: 2000 },
      { id: 'b', ...B, radiusM: 2000 },
    ]
    expect(placeOf({ lat: 0.004, lon: 0 }, wide)?.id).toBe('a')
    expect(placeOf({ lat: 0.006, lon: 0 }, wide)?.id).toBe('b')
    expect(placeOf({ lat: 1, lon: 1 }, wide)).toBeNull()
  })

  it('counts a single share at once, and answers the place by id only', async () => {
    const { h, b } = await withPlaces()
    expect(await take(h, B, false, 0)).toEqual({ kept: true, placeId: b })
    expect(h.emitted).toContainEqual({
      topic: 'presence.atPlace',
      payload: { placeId: b, at: at(0) },
    })
    expect(await take(h, OUTSIDE, false, 1)).toEqual({ kept: true, placeId: null })
    expect(h.emitted).toContainEqual({
      topic: 'presence.leftPlace',
      payload: { placeId: b, at: at(1) },
    })
  })

  it('moves a live share on two agreeing fixes, and a stray one changes nothing', async () => {
    const { h, b } = await withPlaces()
    await take(h, B, true, 0)
    expect(h.emitted).toEqual([])
    await take(h, B, true, 1)
    await take(h, B, true, 2)
    expect(topics(h.emitted)).toEqual(['presence.atPlace', 'presence.updated'])
    h.emitted.length = 0
    // One stray fix outside, then back: no departure.
    await take(h, OUTSIDE, true, 3)
    await take(h, B, true, 4)
    expect(h.emitted).toEqual([])
    // Two outside in a row: it left, at the second.
    await take(h, OUTSIDE, true, 5)
    await take(h, OUTSIDE, true, 6)
    expect(h.emitted).toContainEqual({
      topic: 'presence.leftPlace',
      payload: { placeId: b, at: at(6) },
    })
    expect((await h.call(kept, {})).recent.map((r) => [r.kind, r.placeId])).toEqual([
      ['leftPlace', b],
      ['atPlace', b],
    ])
  })

  it('sets home on entering a place marked home, and away at once on leaving it', async () => {
    const { h, a, b } = await withPlaces()
    await take(h, NEAR_A, false, 0)
    expect(h.emitted.slice(0, 3)).toEqual([
      { topic: 'presence.state', payload: { home: true, since: at(0) } },
      { topic: 'presence.arrived', payload: { at: at(0) } },
      { topic: 'presence.atPlace', payload: { placeId: a, at: at(0) } },
    ])
    expect((await h.call(status, {})).home).toBe(true)
    h.emitted.length = 0
    // Straight from home to Place B: one departure, one arrival, and away.
    await take(h, B, false, 30)
    expect(h.emitted.slice(0, 4)).toEqual([
      { topic: 'presence.state', payload: { home: false, since: at(30) } },
      { topic: 'presence.left', payload: { at: at(30) } },
      { topic: 'presence.leftPlace', payload: { placeId: a, at: at(30) } },
      { topic: 'presence.atPlace', payload: { placeId: b, at: at(30) } },
    ])
    expect(await h.call(status, {}, minutes(31))).toMatchObject({ home: false, since: at(30) })
  })

  it('ends the stay, and home, when the place the owner is at is deleted or no longer home', async () => {
    const { h, a } = await withPlaces()
    await take(h, NEAR_A, false, 0)
    h.emitted.length = 0
    await h.call(savePlace, { id: a, label: 'Place A', ...A, home: false }, minutes(1))
    expect(h.emitted.slice(0, 2)).toEqual([
      { topic: 'presence.state', payload: { home: false, since: at(1) } },
      { topic: 'presence.left', payload: { at: at(1) } },
    ])
    h.emitted.length = 0
    await h.call(deletePlace, { id: a }, minutes(2))
    expect(topics(h.emitted)).toEqual(['presence.leftPlace', 'presence.updated'])
    expect((await h.call(kept, {}, minutes(3))).recent[0]).toMatchObject({
      kind: 'leftPlace',
      placeId: a,
    })
  })

  it('moves nothing on a fix less sure than the place, and a place-set home outlives a minute', async () => {
    const { h } = await withPlaces()
    expect(
      await h.call(fix, { ...B, accuracyM: 1000, live: false, at: at(0) }, minutes(0)),
    ).toMatchObject({
      kept: true,
    })
    expect(topics(h.emitted)).not.toContain('presence.atPlace')
    // With a device named the network check runs: home a place set isn't undone at once.
    const d = home({ named: NAMED })
    await d.call(savePlace, { label: 'Place A', ...A, home: true })
    await take(d, NEAR_A, false, 0)
    await d.run('presence.check', minutes(1))
    await d.run('presence.check', minutes(12))
    expect((await d.call(status, {}, minutes(12))).home).toBe(true)
    await d.run('presence.check', minutes(13))
    expect((await d.call(status, {}, minutes(13))).home).toBe(false)
  })

  it('keeps one fix row, reads none older than a day, and the prune takes it after a day', async () => {
    const { h } = await withPlaces()
    for (let n = 0; n < 5; n++) await take(h, OUTSIDE, true, n)
    expect(await h.db.select().from(fixes)).toHaveLength(1)
    const day = RAW_KEEP_MS / 60_000
    await h.run('presence.prune', minutes(4 + day - 1))
    expect((await h.call(kept, {}, minutes(4 + day - 1))).fix.count).toBe(1)
    // A day on, a live fix in Place B alone doesn't agree with the day-old one: no move.
    await h.db.update(fixes).set({ placeId: (await h.call(places, {})).places[1]?.id ?? null })
    await take(h, B, true, 4 + day + 1)
    expect(topics(h.emitted)).not.toContain('presence.atPlace')
    await h.db.delete(fixes)
    await take(h, OUTSIDE, false, 10)
    await h.run('presence.prune', minutes(10 + day + 1))
    expect(await h.db.select().from(fixes)).toEqual([])
  })

  it('keeps nothing while paused or with no place named, and refuses an old fix', async () => {
    const none = home({ named: null })
    expect(await take(none, A, false, 0)).toEqual({ kept: false, placeId: null })
    const { h } = await withPlaces()
    await h.call(setPaused, { paused: true })
    expect(await take(h, A, false, 0)).toEqual({ kept: false, placeId: null })
    await h.call(setPaused, { paused: false })
    const day = RAW_KEEP_MS / 60_000
    expect(await h.call(fix, { ...A, live: false, at: at(0) }, minutes(day + 1))).toEqual({
      kept: false,
      placeId: null,
    })
    expect(await h.db.select().from(fixes)).toEqual([])
    expect(h.emitted).toEqual([])
  })

  it('forgets the fix and the place changes, and keeps the places', async () => {
    const { h } = await withPlaces()
    await take(h, B, false, 0)
    const left = await h.call(forget, {}, minutes(1))
    expect(left.fix.count).toBe(0)
    expect(left.changes.count).toBe(0)
    expect((await h.call(places, {})).places).toHaveLength(2)
  })

  it('changes and deletes a place, and refuses one that is not there', async () => {
    const { h, b } = await withPlaces()
    const moved = await h.call(savePlace, { id: b, label: 'Place B', ...B, radiusM: 500 })
    expect(moved.places.find((p) => p.id === b)?.radiusM).toBe(500)
    expect((await h.call(deletePlace, { id: b })).places.map((p) => p.label)).toEqual(['Place A'])
    await expect(h.call(deletePlace, { id: b })).rejects.toMatchObject({ code: 'unknown_place' })
    expect((await h.call(status, {})).setup).toBeNull()
    expect(await h.db.select().from(placeTable)).toHaveLength(1)
  })

  it('lets no coordinate or label reach an event, a log line or the fix answer', async () => {
    const { h } = await withPlaces()
    const odd = { lat: 0.00512345, lon: 0.00067891 }
    const answers = [
      await take(h, NEAR_A, false, 0),
      await take(h, odd, true, 1),
      await take(h, odd, true, 2),
      await take(h, B, false, 3),
    ]
    const everything = JSON.stringify([h.emitted, h.lines, answers])
    for (const value of ['0.00512345', '0.00067891', '0.0005', '0.01', 'Place A', 'Place B']) {
      expect(everything).not.toContain(value)
    }
    expect(h.lines.length).toBeGreaterThan(2)
  })

  it('makes fix internal, and the places the owner’s alone', () => {
    expect(fix.internal).toBe(true)
    expect(fix.tool).toBe(false)
    expect(fix.automatable).toBe(false)
    for (const action of [places, savePlace, deletePlace]) {
      expect(action.tool).toBe(false)
      expect(action.automatable).toBe(false)
      expect(manifest.master?.may?.[action.name]).toBe('never')
    }
    expect(plugin.actions.map((a) => a.contract.name)).toContain('presence.fix')
  })
})
