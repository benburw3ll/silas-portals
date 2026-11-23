// people.find, people.upcoming, the daily line and the terms, on a test database. Invented
// people and places, and a fake clock in a zone whose day is not UTC's.
import type { PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it } from 'vitest'
import { add, find, list, note, setDetail, update, upcoming } from '../contract.ts'
import { PEOPLE_LINE_VIEW, PEOPLE_NEXT_VIEW } from '../glance.ts'
import plugin from '../server/index.ts'
import { run } from './helpers.ts'

let db: PluginDb

beforeEach(() => {
  db = testDb(plugin.migrations)
})

describe('people.find', () => {
  it('finds by a how-met word alone, a note word or a nickname, name hits first', async () => {
    const { ctx } = fakeContext({ now: new Date('2026-03-02T09:00:00.000Z'), db })
    const a = await run(add, { name: 'Person A', howMet: 'Barista at Café Example, mornings' }, ctx)
    const b = await run(add, { name: 'Person B', nickname: 'Ziggy' }, ctx)
    await run(note, { personId: b.id, text: 'Plays the cello at Café Example on Sundays' }, ctx)
    const c = await run(add, { name: 'Example Person C' }, ctx)

    const cafe = await run(find, { query: 'cafe' }, ctx)
    expect(cafe.hits.map((h) => [h.id, h.matched])).toEqual([
      [a.id, 'howMet'],
      [b.id, 'note'],
    ])
    expect(cafe.hits[1]?.snippet).toBe('Plays the cello at Café Example on Sundays')

    expect((await run(find, { query: 'cello' }, ctx)).hits.map((h) => h.id)).toEqual([b.id])
    expect((await run(find, { query: 'ziggy' }, ctx)).hits).toMatchObject([
      { id: b.id, matched: 'nickname', snippet: null },
    ])
    // A name hit ranks before a how-met hit, and both before a note.
    expect((await run(find, { query: 'example' }, ctx)).hits.map((h) => h.id)).toEqual([
      c.id,
      a.id,
      b.id,
    ])

    await run(update, { id: a.id, archived: true }, ctx)
    expect((await run(find, { query: 'barista' }, ctx)).hits).toEqual([])
    expect((await run(find, { query: 'barista', archived: true }, ctx)).hits).toHaveLength(1)
  })

  it('never answers a detail, nor does people.list, people.upcoming or a glance view (#1126)', async () => {
    const { ctx } = fakeContext({ now: new Date('2026-03-02T09:00:00.000Z'), db })
    const a = await run(add, { name: 'Person A', birthday: { month: 3, day: 9 } }, ctx)
    await run(
      setDetail,
      { personId: a.id, kind: 'address', label: 'Home', value: '1 Zebrafield Road' },
      ctx,
    )
    await run(setDetail, { personId: a.id, kind: 'email', value: 'zebra@example.invalid' }, ctx)
    // people.find doesn't match details (a call made in #1126).
    expect((await run(find, { query: 'zebrafield' }, ctx)).hits).toEqual([])
    const answers = [
      await run(find, { query: 'person' }, ctx),
      await run(list, {}, ctx),
      await run(upcoming, {}, ctx),
      await plugin.glance?.(PEOPLE_LINE_VIEW, ctx),
      await plugin.glance?.(PEOPLE_NEXT_VIEW, ctx),
    ]
    expect(answers[0]).toMatchObject({ hits: [{ id: a.id }] })
    const seen = JSON.stringify(answers)
    expect(seen).toContain('Person A')
    for (const words of ['Zebrafield', 'example.invalid', 'details']) {
      expect(seen).not.toContain(words)
    }
  })
})

describe('people.upcoming and the daily line', () => {
  it("counts from the owner's day, today first, with an age only with a year", async () => {
    // 20:00 UTC on 1 March is already 2 March in the owner's zone.
    const { ctx } = fakeContext({
      now: new Date('2026-03-01T20:00:00.000Z'),
      owner: { timeZone: 'Asia/Tokyo' },
      db,
    })
    const today = await run(
      add,
      { name: 'Person A', birthday: { month: 3, day: 2, year: 1990 } },
      ctx,
    )
    await run(add, { name: 'Person B', birthday: { month: 3, day: 1 } }, ctx)
    const soon = await run(add, { name: 'Person C', birthday: { month: 3, day: 10 } }, ctx)
    const gone = await run(add, { name: 'Person D', birthday: { month: 3, day: 2 } }, ctx)
    await run(update, { id: gone.id, archived: true }, ctx)

    expect(await run(upcoming, {}, ctx)).toEqual({
      today: '2026-03-02',
      birthdays: [
        { personId: today.id, name: 'Person A', on: '2026-03-02', inDays: 0, turns: 36 },
        { personId: soon.id, name: 'Person C', on: '2026-03-10', inDays: 8, turns: null },
      ],
      texts: { at: null, daysAhead: null },
    })
    expect(await plugin.knows?.dailyLine('2026-03-02', ctx)).toBe(
      'Birthday today: Person A (turns 36)',
    )
    expect(await plugin.knows?.dailyLine('2026-03-03', ctx)).toBe(
      'Next birthday: Person C in 7 days',
    )
  })

  it('answers names, nicknames and circles as terms, but no everyday or short one-word one', async () => {
    const { ctx } = fakeContext({ now: new Date('2026-03-02T09:00:00.000Z'), db })
    await run(add, { name: 'Person A', nickname: 'Ace', circle: 'Climbing' }, ctx)
    const b = await run(add, { name: 'Person B' }, ctx)
    await run(update, { id: b.id, archived: true }, ctx)
    // "Will" would send "what will I eat tonight" to People alone; "Al" is too short to trust.
    await run(add, { name: 'Person C', nickname: 'Will' }, ctx)
    await run(add, { name: 'Al', nickname: 'MAY' }, ctx)
    await run(add, { name: 'June Example' }, ctx)
    expect([...((await plugin.terms?.(ctx)) ?? [])].sort()).toEqual([
      'Ace',
      'Climbing',
      'June Example',
      'Person A',
      'Person C',
    ])
  })
})
