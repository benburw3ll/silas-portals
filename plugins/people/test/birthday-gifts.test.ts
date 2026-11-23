// The job that works out the birthday text's gift ideas ahead (#1127), and the text that reads
// them, on a fake clock with the fake AI client: a refused call, five people ahead, the nudge off.
// Invented people and notes only.
import { ActionError, MAX_NUDGE_TEXT_CHARS, type PluginContext, type PluginDb } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it } from 'vitest'
import { add, get, removeNote } from '../contract.ts'
import plugin from '../server/index.ts'
import { birthdayGiftsJob } from '../server/gifts.ts'
import { ASK_SILAS, BIRTHDAYS_NUDGE } from '../server/remind.ts'
import { giftIdeas } from '../server/schema.ts'
import { run } from './helpers.ts'

const DAY = '2030-06-15'
const TEXTS = { textAt: '09:00', daysAhead: 7 }
const FOOT = '/people shows everyone coming up.'
let db: PluginDb

/** A context at `iso` with the texts' wants set and, unless the options say so, the nudge on. */
const at = (iso: string, opts: FakeContextOptions = {}) =>
  fakeContext({ now: new Date(iso), db, wants: TEXTS, nudgesOn: [BIRTHDAYS_NUDGE], ...opts })
/** Runs the job at `iso`; answers the fake, whose `asked` holds the calls it made. */
const jobAt = async (iso: string, opts: FakeContextOptions = {}) => {
  const fake = at(iso, opts)
  await birthdayGiftsJob.run(fake.job)
  return fake
}
const textOn = async (day: string, ctx: PluginContext) =>
  await plugin.knows?.nudgeText?.({ nudge: BIRTHDAYS_NUDGE, key: day, day }, ctx)
const ideas =
  (...list: string[]) =>
  () => ({ ideas: list })

beforeEach(() => {
  db = testDb(plugin.migrations)
})

describe('the birthday text’s gift ideas', () => {
  it(`a refused call still sends the text, with "${ASK_SILAS}", and is not tried again`, async () => {
    const { ctx } = at(`${DAY}T07:00:00.000Z`)
    await run(add, { name: 'Person B', birthday: { month: 6, day: 22 }, note: 'Bakes bread' }, ctx)
    // No notes: no ideas to ask for, and no line about them.
    await run(add, { name: 'Person C', birthday: { month: 6, day: 22 } }, ctx)

    const capped = await jobAt(`${DAY}T07:05:00.000Z`, {
      json: () => {
        throw new ActionError('ai_cap_reached', 'The daily AI cap is reached.', 429)
      },
    })
    expect(capped.asked).toHaveLength(1)
    const again = await jobAt(`${DAY}T08:05:00.000Z`, { json: ideas('A loaf tin') })
    expect(again.asked).toEqual([])

    expect(await textOn(DAY, ctx)).toBe(
      [
        `In 7 days (Sat 22 Jun): Person B. ${ASK_SILAS}`,
        'In 7 days (Sat 22 Jun): Person C',
        FOOT,
      ].join('\n'),
    )
  })

  it('a deleted note takes the ideas worked out from it out of the text, with no new call', async () => {
    const { ctx } = at(`${DAY}T07:00:00.000Z`)
    const person = await run(
      add,
      { name: 'Person D', birthday: { month: 6, day: 22 }, note: 'Collects vinyl' },
      ctx,
    )
    await jobAt(`${DAY}T07:05:00.000Z`, { json: ideas('A record cleaning kit') })
    expect(await textOn(DAY, ctx)).toContain('Gift ideas: A record cleaning kit')

    const card = await run(get, { id: person.id }, ctx)
    await run(removeNote, { noteId: card.notes[0]?.id ?? '' }, ctx)
    const after = await jobAt(`${DAY}T08:05:00.000Z`, { json: ideas('Something else') })
    expect(after.asked).toEqual([])
    expect(await textOn(DAY, ctx)).not.toContain('record')
  })

  it('five people ahead make three calls at most, and the text stays within its limit', async () => {
    const { ctx } = at(`${DAY}T07:00:00.000Z`)
    const ids: string[] = []
    for (const letter of ['E', 'D', 'C', 'B', 'A']) {
      const name = `Person ${letter} ${'Example '.repeat(8)}`
      const p = await run(add, { name, birthday: { month: 6, day: 22 }, note: 'Likes maps' }, ctx)
      ids.push(p.id)
    }
    const long = (n: number) => `Idea ${String(n)} ${'x'.repeat(70)}`
    const json = ideas(long(1), long(2))

    expect((await jobAt(`${DAY}T07:05:00.000Z`, { json })).asked).toHaveLength(3)
    expect((await jobAt(`${DAY}T08:05:00.000Z`, { json })).asked).toEqual([])
    // The first three by name: A, B and C.
    const kept = await db.select().from(giftIdeas)
    expect(kept.map((r) => r.personId).sort()).toEqual([ids[4], ids[3], ids[2]].sort())
    expect(kept.every((r) => r.day === DAY)).toBe(true)

    const text = (await textOn(DAY, ctx)) ?? ''
    expect(text.length).toBeLessThanOrEqual(MAX_NUDGE_TEXT_CHARS)
    // Two of the five lines fit; the rest are cut at a line end, before the /people line.
    expect(text.split('\n')).toHaveLength(3)
    const [first] = text.split('\n')
    expect(first).toMatch(
      /^In 7 days \(Sat 22 Jun\): Person A Example .*\. Gift ideas: Idea 1 x+ · Idea 2 x+$/,
    )
    expect(text.endsWith(FOOT)).toBe(true)
  })

  it('makes no call while the nudge is off or a want is unset, and drops days gone by', async () => {
    const { ctx } = at(`${DAY}T07:00:00.000Z`)
    await run(add, { name: 'Person B', birthday: { month: 6, day: 22 }, note: 'Bakes bread' }, ctx)
    const json = ideas('A loaf tin')

    expect((await jobAt(`${DAY}T07:05:00.000Z`, { nudgesOn: [], json })).asked).toEqual([])
    const unset = await jobAt(`${DAY}T07:05:00.000Z`, { wants: { textAt: '09:00' }, json })
    expect(unset.asked).toEqual([])

    expect((await jobAt(`${DAY}T07:05:00.000Z`, { json })).asked).toHaveLength(1)
    expect(await db.select().from(giftIdeas)).toHaveLength(1)
    await jobAt('2030-06-16T07:05:00.000Z', { nudgesOn: [] })
    expect(await db.select().from(giftIdeas)).toEqual([])
  })
})
