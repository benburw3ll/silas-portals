// The details-and-gift-ideas migration (#1126) on an empty home and on a synthetic home from O30:
// its people, circles and notes stay, a gift note becomes a plain one, and details start empty.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { circles, get, list, remove, setDetail } from '../contract.ts'
import plugin from '../server/index.ts'
import { details, giftIdeas } from '../server/schema.ts'
import { run } from './helpers.ts'

/** Sorts after O30's init migration and before the details one, so it seeds O30's tables. */
const SEED = '20261123005037_seed'
const AT = '2026-02-20T10:00:00.000Z'
const NOW = new Date('2026-03-02T09:00:00.000Z')

const SEED_SQL = [
  `INSERT INTO people_circles (id, name, name_key, sort, created_at, updated_at) VALUES ('c-1', 'Climbing', 'climbing', 0, '${AT}', '${AT}');`,
  `INSERT INTO people_people (id, name, nickname, circle_id, how_met, met_on, birthday_month, birthday_day, birth_year, remind, source, archived_at, created_at, updated_at) VALUES ('p-a', 'Person A', 'Ace', 'c-1', 'At the example wall', NULL, 4, 15, 1990, 1, 'widget', NULL, '${AT}', '${AT}');`,
  `INSERT INTO people_people (id, name, nickname, circle_id, how_met, met_on, birthday_month, birthday_day, birth_year, remind, source, archived_at, created_at, updated_at) VALUES ('p-b', 'Person B', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 1, 'import', NULL, '${AT}', '${AT}');`,
  `INSERT INTO people_notes (id, person_id, text, kind, day, created_at, updated_at) VALUES ('n-1', 'p-a', 'Likes example tea', 'note', '2026-02-20', '${AT}', '${AT}');`,
  `INSERT INTO people_notes (id, person_id, text, kind, day, created_at, updated_at) VALUES ('n-2', 'p-a', 'An example book', 'gift', '2026-02-21', '2026-02-21T10:00:00.000Z', '2026-02-21T10:00:00.000Z');`,
].join('\n')

describe('the details migration', () => {
  it('applies on an empty home', async () => {
    const { ctx } = fakeContext({ now: NOW, db: testDb(plugin.migrations) })
    expect(await ctx.db.select().from(details)).toEqual([])
    expect(await ctx.db.select().from(giftIdeas)).toEqual([])
    expect((await run(list, {}, ctx)).people).toEqual([])
  })

  it("applies on a home with O30's tables and rows, keeping them", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'people-details-'))
    cpSync(fileURLToPath(new URL('../migrations/', import.meta.url)), dir, { recursive: true })
    mkdirSync(join(dir, SEED))
    writeFileSync(join(dir, SEED, 'migration.sql'), SEED_SQL)
    try {
      const { ctx } = fakeContext({ now: NOW, db: testDb(pathToFileURL(`${dir}/`)) })
      expect((await run(list, {}, ctx)).people.map((p) => [p.id, p.circle])).toEqual([
        ['p-a', 'Climbing'],
        ['p-b', null],
      ])
      expect((await run(circles, {}, ctx)).circles).toMatchObject([{ id: 'c-1', count: 1 }])
      const card = await run(get, { id: 'p-a' }, ctx)
      expect(card).toMatchObject({
        nickname: 'Ace',
        birthday: { month: 4, day: 15, year: 1990 },
        details: [],
        noteCount: 2,
      })
      expect(card.notes.map((n) => [n.id, n.kind])).toEqual([
        ['n-2', 'note'],
        ['n-1', 'note'],
      ])
      // The new table takes a detail, and a person's deletion takes it along.
      await run(setDetail, { personId: 'p-b', kind: 'phone', value: '555-0100' }, ctx)
      expect((await run(get, { id: 'p-b' }, ctx)).details).toHaveLength(1)
      expect(await run(remove, { id: 'p-b' }, ctx)).toEqual({ removed: true, notes: 0 })
      expect(await ctx.db.select().from(details)).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
