// The meal portal master's daily line (ADR-0025), on synthetic rows only, in the tables' real
// shapes: ticks by weekday for the week in progress, and a history record per ended day.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { fromLegacy } from '../server/plan.ts'
import { mealPlugin } from '../server/index.ts'
import { checks, history, planVersions, state } from '../server/schema.ts'
import { endOfDay } from '../server/week.ts'

/** Thursday of the week of Monday 2026-03-02. */
const TODAY = '2026-03-05'

function setup(now = '2026-03-05T14:00:00.000Z') {
  const plugin = mealPlugin()
  const db = testDb(plugin.migrations)
  const { ctx } = fakeContext({ db, now: new Date(now), owner: { timeZone: 'UTC' } })
  const line = (day: string) => plugin.knows?.dailyLine(day, ctx)
  return { ctx, line }
}

describe('the meal master', () => {
  it("counts the day in progress's ticks against what is due, optional items left out", async () => {
    const { ctx, line } = setup()
    expect(await line(TODAY)).toBeNull()
    const plan = fromLegacy(
      {
        split: [],
        groups: [{ name: 'Meal 1', items: ['Oats', 'Eggs', 'Fruit (optional)'] }],
        pins: [],
      },
      null,
    )
    const [oats, eggs, fruit] = plan.foods.map((f) => f.id)
    await ctx.db.insert(planVersions).values({ savedAt: '2026-03-01', source: 'pdf', plan })
    await ctx.db.insert(state).values({
      id: 1,
      week: '2026-03-02',
      cur: 'Thu',
      split: {},
      trained: [],
      left: null,
      top: null,
    })
    await ctx.db.insert(checks).values([
      { day: 'Thu', item: oats ?? '', done: true },
      { day: 'Thu', item: eggs ?? '', done: false },
      { day: 'Thu', item: fruit ?? '', done: true },
      // Another weekday's tick never counts for today.
      { day: 'Wed', item: eggs ?? '', done: true },
    ])
    expect(await line(TODAY)).toBe('1 of 2 meal items checked off.')
    // A day that is neither ended nor in progress has no line.
    expect(await line('2026-03-04')).toBeNull()
  })

  it('leaves a folder named optional out of the count, as the perfect day does', async () => {
    const { ctx, line } = setup()
    const plan = fromLegacy(
      {
        split: [],
        groups: [
          { name: 'Meal 1', items: ['Oats'] },
          { name: 'Optional snacks', items: ['Nuts'] },
        ],
        pins: [],
      },
      null,
    )
    const oats = plan.foods[0]?.id ?? ''
    await ctx.db.insert(planVersions).values({ savedAt: '2026-03-01', source: 'pdf', plan })
    await ctx.db.insert(state).values({
      id: 1,
      week: '2026-03-02',
      cur: 'Thu',
      split: {},
      trained: [],
      left: null,
      top: null,
    })
    await ctx.db.insert(checks).values({ day: 'Thu', item: oats, done: true })
    expect(await line(TODAY)).toBe('1 of 1 meal items checked off.')
    const ended = endOfDay({
      plan,
      week: '2026-03-02',
      cur: 'Thu',
      ticks: new Map([[oats, { done: true, checkedAt: null }]]),
      trained: [],
      endedAt: '2026-03-05T21:00:00',
    })
    expect(ended).toMatchObject({ perfect: true, record: { dueCount: 1, doneCount: 1 } })
  })

  it("never stores a past day's half-ticked count: a meal day left open has no line", async () => {
    const { ctx, line } = setup()
    const plan = fromLegacy(
      { split: [], groups: [{ name: 'Meal 1', items: ['Oats'] }], pins: [] },
      null,
    )
    const oats = plan.foods[0]?.id ?? ''
    await ctx.db.insert(planVersions).values({ savedAt: '2026-03-01', source: 'pdf', plan })
    // End day wasn't pressed on Wednesday, so the meal day in progress is still Wed on Thursday.
    await ctx.db.insert(state).values({
      id: 1,
      week: '2026-03-02',
      cur: 'Wed',
      split: {},
      trained: [],
      left: null,
      top: null,
    })
    await ctx.db.insert(checks).values({ day: 'Wed', item: oats, done: true })
    expect(await line('2026-03-04')).toBeNull()
    expect(await line(TODAY)).toBeNull()
  })

  it('counts the meal day in progress as today until it turns at 04:00, as the console shows it', async () => {
    // 01:30 on Friday: the calendar is on Friday, the meal day still on Thursday.
    const { ctx, line } = setup('2026-03-06T01:30:00.000Z')
    const plan = fromLegacy(
      { split: [], groups: [{ name: 'Meal 1', items: ['Oats', 'Eggs'] }], pins: [] },
      null,
    )
    const oats = plan.foods[0]?.id ?? ''
    await ctx.db.insert(planVersions).values({ savedAt: '2026-03-01', source: 'pdf', plan })
    await ctx.db.insert(state).values({
      id: 1,
      week: '2026-03-02',
      cur: 'Thu',
      split: {},
      trained: [],
      left: null,
      top: null,
    })
    await ctx.db.insert(checks).values({ day: 'Thu', item: oats, done: true })
    expect(await line('2026-03-06')).toBe('1 of 2 meal items checked off.')
    // Thursday is a past calendar day: never counted from its ticks.
    expect(await line(TODAY)).toBeNull()
  })

  it('reads an ended day from its history record, the last one when it ended twice', async () => {
    const { ctx, line } = setup()
    await ctx.db.insert(history).values([
      { date: '2026-03-04', record: { date: '2026-03-04', dueCount: 5, doneCount: 2 } },
      { date: '2026-03-04', record: { date: '2026-03-04', dueCount: 5, doneCount: 5 } },
      { date: '2026-03-03', record: { date: '2026-03-03', note: 'no counts' } },
    ])
    expect(await line('2026-03-04')).toBe('5 of 5 meal items checked off.')
    expect(await line('2026-03-03')).toBeNull()
  })
})
