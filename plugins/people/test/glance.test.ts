// People's glance views (../glance.ts and the server's hook): the next birthday as a line and as a
// due item with no clock time, the Coming up rows and the body's subtitle. Invented people only.
import { DuePayload, LinePayload, type PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it } from 'vitest'
import { add, update, type Person, type UpcomingBirthday } from '../contract.ts'
import {
  comingRow,
  nextDue,
  nextLine,
  nextSubtitle,
  PEOPLE_COMING_VIEW,
  PEOPLE_LINE_VIEW,
  PEOPLE_NEXT_VIEW,
  tileRows,
} from '../glance.ts'
import { manifest } from '../manifest.ts'
import plugin from '../server/index.ts'

const b = (name: string, on: string, inDays: number, turns: number | null = null) =>
  ({ personId: `id-${name}`, name, on, inDays, turns }) satisfies UpcomingBirthday

describe("People's glance payloads", () => {
  it('say there are no birthdays yet, with no due item', () => {
    expect(nextLine([])).toEqual({ value: '--', state: 'No birthdays yet', tone: 'neutral' })
    expect(nextDue([])).toBeNull()
    expect(nextSubtitle([])).toBe('No birthdays yet')
    expect(tileRows([])).toEqual([])
  })

  it('name the next birthday in days, and never give the due item a clock time', () => {
    const coming = [b('Person B', '2026-11-29', 6, 40), b('Person A', '2027-04-15', 143)]
    expect(nextLine(coming)).toEqual({
      value: '6d',
      state: "Person B's birthday",
      tone: 'neutral',
    })
    expect(nextDue(coming)).toEqual({
      title: 'Person B · Sun 29 Nov',
      at: null,
      state: 'in 6 days',
    })
    expect(nextSubtitle(coming)).toBe('Next: Person B in 6 days')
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

  it("say today's birthdays, several on one day by name and how many more", () => {
    const coming = [
      b('Person A', '2026-11-23', 0),
      b('Person C', '2026-11-23', 0),
      b('Person D', '2026-11-23', 0),
      b('Person B', '2026-11-29', 6),
    ]
    expect(nextLine(coming)).toEqual({
      value: 'Today',
      state: 'Person A and 2 more',
      tone: 'neutral',
    })
    expect(nextDue(coming)).toEqual({
      title: 'Person A and 2 more · Mon 23 Nov',
      at: null,
      state: 'today',
    })
    expect(nextSubtitle(coming)).toBe('Birthday today: Person A, Person C and 1 more')
    expect(nextSubtitle(coming.slice(1, 2))).toBe('Birthday today: Person C')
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
      { id: PEOPLE_NEXT_VIEW, label: 'Next birthday', shape: 'due' },
      { id: PEOPLE_COMING_VIEW, label: 'Coming up', shape: 'card' },
    ])
  })

  it('answers from the stored people and the owner day, archived people left out', async () => {
    expect(await plugin.glance?.(PEOPLE_LINE_VIEW, ctx())).toEqual(nextLine([]))
    expect(await plugin.glance?.(PEOPLE_NEXT_VIEW, ctx())).toBeNull()

    // Person Z's birthday is nearest, but Person Z is archived.
    const z = await run({ name: 'Person Z', birthday: { month: 3, day: 3 } })
    await impl(update).run(update.input.parse({ id: z.id, archived: true }), ctx())
    await run({ name: 'Person A', birthday: { month: 3, day: 8 } })
    await run({ name: 'Person B', birthday: { month: 7, day: 1, year: 1990 } })
    await run({ name: 'Person C' })

    const line = LinePayload.parse(await plugin.glance?.(PEOPLE_LINE_VIEW, ctx()))
    expect(line).toEqual({ value: '6d', state: "Person A's birthday", tone: 'neutral' })
    const due = DuePayload.parse(await plugin.glance?.(PEOPLE_NEXT_VIEW, ctx()))
    expect(due).toEqual({ title: 'Person A · Sun 8 Mar', at: null, state: 'in 6 days' })
    // A card has no payload: core answers its state, and the widget draws it.
    expect(await plugin.glance?.(PEOPLE_COMING_VIEW, ctx())).toBeNull()
  })
})
