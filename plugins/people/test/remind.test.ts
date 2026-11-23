// The birthday texts' `met` and text (#1006) on a test database: who is named, the gift ideas the
// job kept (#1127), nothing to say, and 29 February both ways. Invented people; the run's day
// stands in for the clock (the engine on core's fake clock is apps/core/test/people.test.ts).
import type { PluginContext, PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it } from 'vitest'
import { add, note, update, upcoming } from '../contract.ts'
import { manifest } from '../manifest.ts'
import plugin from '../server/index.ts'
import { birthdayGiftsJob } from '../server/gifts.ts'
import { BIRTHDAYS_NUDGE, TEXT_AT } from '../server/remind.ts'
import { run } from './helpers.ts'

let db: PluginDb
const ctxWith = (wants: Record<string, unknown>, at = '2030-06-01T08:00:00.000Z') =>
  fakeContext({ now: new Date(at), db, wants }).ctx
const TEXTS = { textAt: '09:00', daysAhead: 7 }
const FOOT = '/people shows everyone coming up.'

const metOn = async (day: string, ctx: PluginContext) =>
  await plugin.knows?.met?.({ name: TEXT_AT, value: '09:00' }, day, ctx)
const textOn = async (day: string, ctx: PluginContext) =>
  await plugin.knows?.nudgeText?.({ nudge: BIRTHDAYS_NUDGE, key: day, day }, ctx)

beforeEach(() => {
  db = testDb(plugin.migrations)
})

describe('the birthday texts', () => {
  it('ship with both wants at no goal, and people.upcoming says when they go', async () => {
    expect(manifest.master?.wants?.parse({})).toEqual({ textAt: null, daysAhead: null })
    expect((await run(upcoming, {}, ctxWith({}))).texts).toEqual({ at: null, daysAhead: null })
    expect((await run(upcoming, {}, ctxWith(TEXTS))).texts).toEqual({ at: '09:00', daysAhead: 7 })
  })

  it('name today’s birthdays with the age, and the one 7 days away with gift ideas from their notes', async () => {
    const ctx = ctxWith(TEXTS)
    const a = await run(add, { name: 'Person A', birthday: { month: 6, day: 15, year: 1999 } }, ctx)
    await run(note, { personId: a.id, text: 'Flies kites' }, ctx)
    await run(add, { name: 'Person C', birthday: { month: 6, day: 15 } }, ctx)
    const off = await run(add, { name: 'Person D', birthday: { month: 6, day: 15 } }, ctx)
    await run(update, { id: off.id, remind: false }, ctx)
    const gone = await run(add, { name: 'Person E', birthday: { month: 6, day: 22 } }, ctx)
    await run(update, { id: gone.id, archived: true }, ctx)
    const b = await run(add, { name: 'Person B', birthday: { month: 6, day: 22, year: 1990 } }, ctx)
    await run(note, { personId: b.id, text: 'Took up climbing' }, ctx)
    await run(
      note,
      { personId: b.id, text: 'Drinks green tea' },
      ctxWith({}, '2030-06-02T08:00:00.000Z'),
    )

    // The evening before, past 09:00, the job works out the next text's ideas: Person B's alone.
    const job = fakeContext({
      now: new Date('2030-06-14T20:05:00.000Z'),
      db,
      wants: TEXTS,
      nudgesOn: [BIRTHDAYS_NUDGE],
      json: () => ({ ideas: ['A climbing guidebook', 'A green tea sampler', 'A third idea'] }),
    })
    await birthdayGiftsJob.run(job.job)
    expect(job.asked).toHaveLength(1)
    expect(job.asked[0]?.messages).toEqual([
      { role: 'user', content: '- Drinks green tea\n- Took up climbing' },
    ])

    expect(await metOn('2030-06-15', ctx)).toBe(false)
    // Today's line carries no ideas, though Person A has notes.
    expect(await textOn('2030-06-15', ctx)).toBe(
      [
        '🎂 Today: Person A turns 31 · Person C',
        'In 7 days (Sat 22 Jun): Person B, turns 40. Gift ideas: A climbing guidebook · A green tea sampler',
        FOOT,
      ].join('\n'),
    )
    // Without `daysAhead`, only the day itself.
    expect(await textOn('2030-06-15', ctxWith({ textAt: '09:00' }))).toBe(
      ['🎂 Today: Person A turns 31 · Person C', FOOT].join('\n'),
    )
  })

  it('have nothing to say on a day with none, or once everyone named is gone', async () => {
    const ctx = ctxWith(TEXTS)
    const a = await run(add, { name: 'Person A', birthday: { month: 6, day: 15 } }, ctx)
    const off = await run(add, { name: 'Person B', birthday: { month: 6, day: 20 } }, ctx)
    await run(update, { id: off.id, remind: false }, ctx)
    expect(await metOn('2030-06-10', ctx)).toBe(true)
    // Person B's birthday is today and 7 days on, but their reminder is off.
    expect(await metOn('2030-06-20', ctx)).toBe(true)
    expect(await metOn('2030-06-13', ctx)).toBe(true)
    expect(await metOn('2030-06-15', ctx)).toBe(false)
    // Archived after `met` ran: the message is skipped.
    await run(update, { id: a.id, archived: true }, ctx)
    expect(await textOn('2030-06-15', ctx)).toBe('')
  })

  it('text a 29 February birthday on 28 February in a year without one, and on 29 February in a leap year', async () => {
    const ctx = ctxWith(TEXTS)
    await run(add, { name: 'Person L', birthday: { month: 2, day: 29 } }, ctx)
    expect(await textOn('2027-02-28', ctx)).toBe(['🎂 Today: Person L', FOOT].join('\n'))
    expect(await textOn('2027-02-21', ctx)).toBe(
      ['In 7 days (Sun 28 Feb): Person L', FOOT].join('\n'),
    )
    expect(await metOn('2028-02-28', ctx)).toBe(true)
    expect(await textOn('2028-02-29', ctx)).toBe(['🎂 Today: Person L', FOOT].join('\n'))
    expect(await textOn('2028-02-22', ctx)).toBe(
      ['In 7 days (Tue 29 Feb): Person L', FOOT].join('\n'),
    )
  })
})
