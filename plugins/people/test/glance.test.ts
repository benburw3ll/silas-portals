// People's glance views (../glance.ts and the server's hook): the people kept and a birthday
// close by as the line (the body's subtitle too), the next birthday as a due item with no clock
// time, and the Coming up rows. Invented people only.
import { DuePayload, LinePayload, type PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it } from 'vitest'
import { add, update, type Person, type UpcomingBirthday } from '../contract.ts'
import {
  comingRow,
  nextDue,
  nextLine,
  PEOPLE_LINE_VIEW,
  PEOPLE_NEXT_VIEW,
  peopleLine,
  tileRows,
} from '../glance.ts'
import { manifest } from '../manifest.ts'
import plugin from '../server/index.ts'

const b = (name: string, on: string, inDays: number, turns: number | null = null) =>
  ({ personId: `id-${name}`, name, on, inDays, turns }) satisfies UpcomingBirthday

describe("People's glance payloads", () => {
  it('say no one is here yet, with no due item', () => {
    expect(nextLine(0, [])).toEqual({ value: 'No one yet', state: '', tone: 'neutral' })
    expect(nextDue([])).toBeNull()
    expect(tileRows([])).toEqual([])
  })

  it('count the people, name a birthday within 30 days, and never give the due item a clock time', () => {
    const coming = [b('Person B', '2026-11-29', 6, 40), b('Person A', '2027-04-15', 143)]
    expect(nextLine(12, coming)).toEqual({
      value: "12 people · Person B's birthday in 6d",
      state: '',
      tone: 'neutral',
    })
    // Past 30 days, only the count; one person is "1 person".
    expect(peopleLine(12, coming.slice(1))).toBe('12 people')
    expect(peopleLine(1, [b('Person A', '2026-12-22', 30)])).toBe(
      "1 person · Person A's birthday in 30d",
    )
    expect(peopleLine(1, [b('Person A', '2026-12-23', 31)])).toBe('1 person')
    expect(nextDue(coming)).toEqual({
      title: 'Person B · Sun 29 Nov',
      at: null,
      state: 'in 6 days',
    })
    expect(comingRow(coming[0] as UpcomingBirthday)).toEqual({
      personId: 'id-Person B',
      name: 'Person B',
      day: 'Sun 29 Nov',
      turns: 'turns 40',
      inDays: '6d',
    })
    // No age without a year.
    expect(comingRow(coming[1] as UpcomingBirthday).turns).toBeNull()
  })

  it("say today's birthdays: how many in the line, by name and how many more when due", () => {
    const coming = [
      b('Person A', '2026-11-23', 0),
      b('Person C', '2026-11-23', 0),
      b('Person D', '2026-11-23', 0),
      b('Person B', '2026-11-29', 6),
    ]
    expect(peopleLine(4, coming)).toBe('4 people · 3 birthdays today')
    expect(peopleLine(4, coming.slice(1, 2))).toBe("4 people · Person C's birthday today")
    expect(nextDue(coming)).toEqual({
      title: 'Person A and 2 more · Mon 23 Nov',
      at: null,
      state: 'today',
    })
    expect(tileRows(coming).map((r) => [r.day, r.inDays])).toEqual([
      ['Today', ''],
      ['Today', ''],
      ['Today', ''],
    ])
  })
})

describe("People's glance hook", () => {
  let db: PluginDb
  beforeEach(() => {
    db = testDb(plugin.migrations)
  })
  // 2026-03-02 is the owner's day (the fake owner lives in UTC).
  const ctx = () => fakeContext({ now: new Date('2026-03-02T09:00:00.000Z'), db }).ctx
  const impl = (contract: typeof add | typeof update) => {
    const found = plugin.actions.find((a) => a.contract === contract)
    if (found === undefined) throw new Error(`no action ${contract.name}`)
    return found
  }
  const run = async (input: Parameters<typeof add.input.parse>[0]) =>
    (await impl(add).run(add.input.parse(input), ctx())) as Person

  it('declares the line, the due item and the Coming up card', () => {
    expect(manifest.scene?.glance).toEqual([
      { id: PEOPLE_LINE_VIEW, label: 'At a glance', shape: 'line' },
      {
        id: PEOPLE_NEXT_VIEW,
        label: 'Next birthday',
        shape: 'due',
        // Its own empty line (#838): with no birthday, the step that fills it.
        empty: 'Add a birthday in People',
      },
      // The Coming up tile: the widget's `cards.coming` draws it.
      { id: 'coming', label: 'Coming up', shape: 'card' },
    ])
  })

  it('answers from the stored people and the fake clock, archived people left out', async () => {
    const lineNow = async () =>
      LinePayload.parse(await plugin.glance?.(PEOPLE_LINE_VIEW, ctx())).value
    expect(await lineNow()).toBe('No one yet')
    expect(await plugin.glance?.(PEOPLE_NEXT_VIEW, ctx())).toBeNull()

    // A birthday four months off is not close by: only the count.
    await run({ name: 'Person B', birthday: { month: 7, day: 1, year: 1990 } })
    await run({ name: 'Person C' })
    expect(await lineNow()).toBe('2 people')

    // Person Z's birthday is nearest, but Person Z is archived: neither counted nor named.
    const z = await run({ name: 'Person Z', birthday: { month: 3, day: 3 } })
    await impl(update).run(update.input.parse({ id: z.id, archived: true }), ctx())
    await run({ name: 'Person A', birthday: { month: 3, day: 8 } })

    const line = LinePayload.parse(await plugin.glance?.(PEOPLE_LINE_VIEW, ctx()))
    expect(line).toEqual({
      value: "3 people · Person A's birthday in 6d",
      state: '',
      tone: 'neutral',
    })
    const due = DuePayload.parse(await plugin.glance?.(PEOPLE_NEXT_VIEW, ctx()))
    expect(due).toEqual({ title: 'Person A · Sun 8 Mar', at: null, state: 'in 6 days' })
    // A card has no payload: core answers its state, and the widget draws it.
    expect(await plugin.glance?.('coming', ctx())).toBeNull()
  })
})
