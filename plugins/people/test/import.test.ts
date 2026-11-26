// people.import (../server/import.ts): the people ticked from a contacts file. A name that is one
// person's only fills what they lack; importing the same rows again adds and fills nothing.
// Invented people only.
import type { ActionContract, PluginContext, PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { add, get, importPeople, list, setDetail, ImportPerson } from '../contract.ts'
import plugin from '../server/index.ts'

let db: PluginDb
const at = () => fakeContext({ now: new Date('2026-03-02T09:00:00.000Z'), db })

async function run<I extends z.ZodType, O extends z.ZodType>(
  contract: ActionContract<I, O>,
  input: z.input<I>,
  ctx: PluginContext,
): Promise<z.output<O>> {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error(`no action ${contract.name}`)
  return contract.output.parse(await found.run(contract.input.parse(input), ctx))
}

const everyone = async () => (await run(list, { archived: true }, at().ctx)).people

beforeEach(() => {
  db = testDb(plugin.migrations)
})

describe('people.import', () => {
  it('refuses a blank name, which add and update answer with a sentence (#1207)', () => {
    expect(ImportPerson.safeParse({ name: '   ' }).success).toBe(false)
  })

  it('adds new people once: the same rows again add no one and fill nothing', async () => {
    const rows: ImportPerson[] = [
      { name: 'Person A', birthday: { month: 4, day: 15, year: 1990 } },
      { name: 'Person B', nickname: 'Bee', birthday: null },
      { name: 'Person C' },
    ]
    const first = at()
    expect(await run(importPeople, { people: rows }, first.ctx)).toEqual({
      added: 3,
      filled: 0,
      skipped: 0,
    })
    const topics = first.emitted.map((e) => e.topic)
    expect(topics.filter((t) => t === 'people.added')).toHaveLength(3)
    expect(topics.filter((t) => t === 'people.updated')).toHaveLength(1)
    expect(first.emitted.find((e) => e.topic === 'people.added')?.payload).toMatchObject({
      hasBirthday: true,
      source: 'import',
    })

    const again = at()
    expect(await run(importPeople, { people: rows }, again.ctx)).toEqual({
      added: 0,
      filled: 0,
      skipped: 3,
    })
    expect(again.emitted).toEqual([])
    expect((await everyone()).map((p) => [p.name, p.source])).toEqual([
      ['Person A', 'import'],
      ['Person B', 'import'],
      ['Person C', 'import'],
    ])
  })

  it('fills a birthday or nickname only where missing, and adds a name several people share', async () => {
    const { ctx } = at()
    await run(add, { name: 'Café Example' }, ctx)
    await run(add, { name: 'Person B', birthday: { month: 1, day: 2 } }, ctx)
    await run(add, { name: 'Person D' }, ctx)
    await run(add, { name: 'Person D', nickname: 'Dee' }, ctx)
    const rows: ImportPerson[] = [
      { name: ' cafe   EXAMPLE ', nickname: 'Cee', birthday: { month: 3, day: 4 } },
      { name: 'Person B', nickname: 'Bee', birthday: { month: 5, day: 6, year: 1980 } },
      { name: 'Person D', birthday: { month: 7, day: 8 } },
      { name: 'Café Example', birthday: { month: 9, day: 9 } },
    ]
    expect(await run(importPeople, { people: rows }, at().ctx)).toEqual({
      added: 1,
      filled: 2,
      skipped: 1,
    })
    const now = (await everyone()).map((p) => [p.name, p.nickname, p.birthday])
    expect(now).toHaveLength(5)
    expect(now).toEqual(
      expect.arrayContaining([
        ['Café Example', 'Cee', { month: 3, day: 4, year: null }],
        // Has a birthday of their own: only the nickname it lacked.
        ['Person B', 'Bee', { month: 1, day: 2, year: null }],
        ['Person D', null, null],
        ['Person D', 'Dee', null],
        ['Person D', null, { month: 7, day: 8, year: null }],
      ]),
    )
    // The same rows again: the added Person D has it all already.
    expect(await run(importPeople, { people: rows }, at().ctx)).toEqual({
      added: 0,
      filled: 0,
      skipped: 4,
    })
  })

  it('adds two people who share a name but not a birthday; a row with no birthday still merges', async () => {
    const rows: ImportPerson[] = [
      { name: 'Sam Example', birthday: { month: 4, day: 15 } },
      { name: 'Sam Example', birthday: { month: 9, day: 9 } },
      { name: 'sam example', nickname: 'Sammy' },
    ]
    expect(await run(importPeople, { people: rows }, at().ctx)).toEqual({
      added: 2,
      filled: 0,
      skipped: 1,
    })
    const now = (await everyone()).map((p) => [p.nickname, p.birthday])
    expect(now).toHaveLength(2)
    expect(now).toEqual(
      expect.arrayContaining([
        ['Sammy', { month: 4, day: 15, year: null }],
        [null, { month: 9, day: 9, year: null }],
      ]),
    )
    expect(await run(importPeople, { people: rows }, at().ctx)).toEqual({
      added: 0,
      filled: 0,
      skipped: 3,
    })
  })
})

describe("people.import's details (#1129)", () => {
  const detailsOf = async (id: string) =>
    (await run(get, { id }, at().ctx)).details.map((d) => [d.kind, d.label, d.value])

  it('adds a new person with their details; the same file again adds no duplicate', async () => {
    const rows: ImportPerson[] = [
      {
        name: 'Person A',
        details: [
          { kind: 'phone', label: 'Cell', value: '555-0100' },
          { kind: 'email', value: 'a@example.invalid' },
          { kind: 'address', label: 'Home', value: '1 Example Street\nExampletown' },
        ],
      },
      // The same person again in the file: their new detail joins, their repeat doesn't.
      {
        name: 'person a',
        details: [
          { kind: 'phone', value: '555 0100' },
          { kind: 'date', label: 'Anniversary', value: '--06-12' },
        ],
      },
    ]
    expect(await run(importPeople, { people: rows }, at().ctx)).toEqual({
      added: 1,
      filled: 0,
      skipped: 1,
    })
    const [a] = await everyone()
    const first = await detailsOf(a?.id ?? '')
    expect(first).toEqual([
      ['address', 'Home', '1 Example Street\nExampletown'],
      ['phone', 'Cell', '555-0100'],
      ['email', null, 'a@example.invalid'],
      ['date', 'Anniversary', '--06-12'],
    ])

    // Again, the values written another way: case, spacing and a phone's punctuation aside.
    const again: ImportPerson[] = [
      {
        name: 'Person A',
        details: [
          { kind: 'phone', label: 'Home', value: '(555) 0100' },
          { kind: 'email', value: 'A@Example.INVALID' },
          { kind: 'address', value: '1 example street\nExampletown ' },
        ],
      },
    ]
    for (const people of [rows, again]) {
      expect(await run(importPeople, { people }, at().ctx)).toEqual({
        added: 0,
        filled: 0,
        skipped: people.length,
      })
    }
    expect(await detailsOf(a?.id ?? '')).toEqual(first)
  })

  it('a person here keeps every detail they had, gains only the new ones, and counts as filled', async () => {
    const { ctx } = at()
    const a = await run(add, { name: 'Person A', birthday: { month: 4, day: 15 } }, ctx)
    await run(setDetail, { personId: a.id, kind: 'phone', label: 'Work', value: '555-0100' }, ctx)
    await run(setDetail, { personId: a.id, kind: 'other', value: 'Met at the example club' }, ctx)
    const b = await run(add, { name: 'Person B' }, ctx)
    await run(setDetail, { personId: b.id, kind: 'email', value: 'b@example.invalid' }, ctx)

    const rows: ImportPerson[] = [
      // Nothing to fill but a new email: filled, its phone kept as the owner labelled it.
      {
        name: 'Person A',
        birthday: { month: 4, day: 15 },
        details: [
          { kind: 'phone', label: 'Cell', value: '555 0100' },
          { kind: 'email', label: 'Home', value: 'a@example.invalid' },
        ],
      },
      // A birthday to fill, and a detail they have already.
      {
        name: 'Person B',
        birthday: { month: 1, day: 2 },
        details: [{ kind: 'email', value: 'B@example.invalid' }],
      },
    ]
    expect(await run(importPeople, { people: rows }, at().ctx)).toEqual({
      added: 0,
      filled: 2,
      skipped: 0,
    })
    expect(await detailsOf(a.id)).toEqual([
      ['phone', 'Work', '555-0100'],
      ['email', 'Home', 'a@example.invalid'],
      ['other', null, 'Met at the example club'],
    ])
    expect(await detailsOf(b.id)).toEqual([['email', null, 'b@example.invalid']])
    expect(await run(importPeople, { people: rows }, at().ctx)).toEqual({
      added: 0,
      filled: 0,
      skipped: 2,
    })
  })
})
