// people.giftIdeas (#1125) with the fake AI client, and the migration that made every note plain,
// on a synthetic home from before it. Invented people, notes and addresses only.
import { ActionError, type PluginDb } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'
import { add, get, GIFT_IDEA_CHARS, giftIdeas, note } from '../contract.ts'
import plugin from '../server/index.ts'
import { details } from '../server/schema.ts'
import { run } from './helpers.ts'

const T0 = Date.parse('2026-03-02T09:00:00.000Z')
let db: PluginDb
/** A context `min` minutes after T0, on the same database. */
const at = (min = 0, opts: FakeContextOptions = {}) =>
  fakeContext({ now: new Date(T0 + min * 60_000), db, ...opts })

beforeEach(() => {
  db = testDb(plugin.migrations)
})

describe('people.giftIdeas', () => {
  it('sends only the notes’ text, newest first, and answers at most `count` clean one-line ideas', async () => {
    const { ctx } = at()
    const a = await run(
      add,
      {
        name: 'Avery Example',
        nickname: 'Zed',
        circle: 'Quokka Club',
        howMet: 'Met at Example Gym',
        birthday: { month: 6, day: 22, year: 1990 },
        note: 'Loves green tea',
      },
      ctx,
    )
    await run(note, { personId: a.id, text: 'Wants to learn\nthe ukulele' }, at(1).ctx)
    const stamp = new Date(T0).toISOString()
    await db.insert(details).values({
      id: 'd-1',
      personId: a.id,
      kind: 'address',
      label: 'Homestead',
      value: '1 Example Lane',
      sort: 0,
      createdAt: stamp,
      updatedAt: stamp,
    })

    const fake = at(2, {
      json: () => ({
        ideas: [
          '  A ukulele\nstarter kit ',
          'a ukulele starter kit',
          '',
          `A tea ${'set '.repeat(30)}`,
          'A climbing chalk bag',
        ],
      }),
    })
    const out = await run(giftIdeas, { personId: a.id, count: 2 }, fake.ctx)
    expect(out.from).toBe(2)
    expect(out.ideas).toHaveLength(2)
    expect(out.ideas[0]).toBe('A ukulele starter kit')
    expect(out.ideas[1]).toMatch(/^A tea set set .*set…$/)
    expect(out.ideas[1]?.length).toBeLessThanOrEqual(GIFT_IDEA_CHARS)

    expect(fake.asked).toHaveLength(1)
    const [request] = fake.asked
    expect(request).toMatchObject({ model: 'claude-haiku-5-5', effort: 'low' })
    expect(request?.messages).toEqual([
      { role: 'user', content: '- Wants to learn the ukulele\n- Loves green tea' },
    ])
    const sent = JSON.stringify(request)
    for (const kept of [
      'Avery',
      'Zed',
      'Quokka',
      'Example Gym',
      '1990',
      'Example Lane',
      'Homestead',
    ]) {
      expect(sent).not.toContain(kept)
    }
  })

  it('makes no call without notes; a cap answers a reason, and a Silas turn the notes', async () => {
    const a = await run(add, { name: 'Person A' }, at().ctx)
    const quiet = at(1, { json: () => ({ ideas: ['A kite'] }) })
    expect(await run(giftIdeas, { personId: a.id }, quiet.ctx)).toEqual({
      ideas: [],
      from: 0,
      reason: 'There are no notes about them yet, and gift ideas come from the notes.',
    })
    expect(quiet.asked).toEqual([])
    await expect(run(giftIdeas, { personId: 'nobody' }, quiet.ctx)).rejects.toMatchObject({
      code: 'not_found',
    })

    await run(note, { personId: a.id, text: 'Collects postcards' }, at(2).ctx)
    const refuse = (code: string) => () => {
      throw new ActionError(code, 'refused', 409)
    }
    const capped = at(3, { json: refuse('ai_cap_reached') })
    expect(await run(giftIdeas, { personId: a.id }, capped.ctx)).toEqual({
      ideas: [],
      from: 1,
      reason: "Today's AI budget is used up, so no gift ideas for now.",
    })
    const silas = at(3, { json: refuse('no_ai') })
    expect(await run(giftIdeas, { personId: a.id }, silas.ctx)).toEqual({
      ideas: [],
      from: 1,
      notes: ['Collects postcards'],
    })
  })
})

/** Sorts after the first migration and before the plain-notes one, so it seeds O30's rows. */
const SEED = '20261123010000_seed'
const AT = '2026-02-20T10:00:00.000Z'
const SEED_SQL = [
  `INSERT INTO people_people (id, name, source, created_at, updated_at) VALUES ('p-1', 'Person A', 'widget', '${AT}', '${AT}');`,
  `INSERT INTO people_notes (id, person_id, text, kind, day, created_at, updated_at) VALUES ('n-1', 'p-1', 'A book on birds', 'gift', '2026-02-18', '2026-02-18T10:00:00.000Z', '${AT}');`,
  `INSERT INTO people_notes (id, person_id, text, kind, day, created_at, updated_at) VALUES ('n-2', 'p-1', 'Moved to a new flat', 'note', '2026-02-19', '2026-02-19T10:00:00.000Z', '${AT}');`,
].join('\n')

describe('the plain-notes migration (#1125)', () => {
  it('turns every gift note into a note, its text and day kept', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'people-notes-'))
    cpSync(fileURLToPath(new URL('../migrations/', import.meta.url)), dir, { recursive: true })
    mkdirSync(join(dir, SEED))
    writeFileSync(join(dir, SEED, 'migration.sql'), SEED_SQL)
    try {
      const { ctx } = fakeContext({ now: new Date(T0), db: testDb(pathToFileURL(`${dir}/`)) })
      const card = await run(get, { id: 'p-1' }, ctx)
      expect(card.notes.map((n) => [n.id, n.kind, n.text, n.day])).toEqual([
        ['n-2', 'note', 'Moved to a new flat', '2026-02-19'],
        ['n-1', 'note', 'A book on birds', '2026-02-18'],
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
