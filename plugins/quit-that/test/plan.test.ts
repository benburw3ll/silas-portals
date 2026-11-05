// The step-down plan, worked out from synthetic daily counts.
import { describe, expect, it } from 'vitest'
import { planFor } from '../server/plan.ts'

const counts = (m: Record<string, number>) => (day: string) => m[day] ?? 0
const PLAN = { startLimit: 6, goal: 2, stepBy: 1, stepEveryDays: 7 }
const START = '2026-03-01'

describe('the step-down plan', () => {
  it('starts at the start limit and drops on schedule', () => {
    expect(planFor(START, START, PLAN, counts({}))).toEqual({
      phase: 'stepping',
      limit: 6,
      measuringDay: null,
      nextStepOn: '2026-03-08',
      nextLimit: 5,
      held: false,
    })
    expect(planFor('2026-03-07', START, PLAN, counts({})).limit).toBe(6)
    expect(planFor('2026-03-08', START, PLAN, counts({})).limit).toBe(5)
    expect(planFor('2026-03-15', START, PLAN, counts({}))).toMatchObject({
      limit: 4,
      nextStepOn: '2026-03-22',
      nextLimit: 3,
    })
  })

  it('stops at the goal', () => {
    expect(planFor('2026-06-01', START, PLAN, counts({}))).toEqual({
      phase: 'goal',
      limit: 2,
      measuringDay: null,
      nextStepOn: null,
      nextLimit: null,
      held: false,
    })
    const quit = { ...PLAN, startLimit: 1, goal: 0 }
    expect(planFor('2026-03-08', START, quit, counts({}))).toMatchObject({
      phase: 'goal',
      limit: 0,
    })
  })

  it('holds a step after more than 2 days over the limit, and steps again after a good period', () => {
    const three = counts({ '2026-03-01': 7, '2026-03-03': 9, '2026-03-07': 7 })
    expect(planFor('2026-03-08', START, PLAN, three)).toMatchObject({
      limit: 6,
      held: true,
      nextStepOn: '2026-03-15',
      nextLimit: 5,
    })
    expect(planFor('2026-03-15', START, PLAN, three)).toMatchObject({ limit: 5, held: false })
    const two = counts({ '2026-03-01': 7, '2026-03-02': 7, '2026-03-03': 6 })
    expect(planFor('2026-03-08', START, PLAN, two)).toMatchObject({ limit: 5, held: false })
  })

  it('measures a baseline week first, then starts from its average, rounded up', () => {
    const measure = { ...PLAN, startLimit: null }
    expect(planFor('2026-03-03', START, measure, counts({}))).toEqual({
      phase: 'measuring',
      limit: null,
      measuringDay: 3,
      nextStepOn: '2026-03-08',
      nextLimit: null,
      held: false,
    })
    // 37 in 7 days is 5.3 a day, so the plan starts at 6.
    const week = counts({
      '2026-03-01': 2,
      '2026-03-02': 6,
      '2026-03-03': 5,
      '2026-03-04': 7,
      '2026-03-05': 6,
      '2026-03-06': 5,
      '2026-03-07': 6,
    })
    expect(planFor('2026-03-08', START, measure, week)).toMatchObject({
      phase: 'stepping',
      limit: 6,
      nextStepOn: '2026-03-15',
      nextLimit: 5,
    })
    expect(planFor('2026-03-15', START, measure, week).limit).toBe(5)
  })

  it('never starts below the goal, and treats a day before the start as the first day', () => {
    const measure = { ...PLAN, startLimit: null }
    expect(planFor('2026-03-08', START, measure, counts({ '2026-03-02': 1 }))).toMatchObject({
      phase: 'goal',
      limit: 2,
    })
    expect(planFor('2026-02-27', START, measure, counts({})).measuringDay).toBe(1)
  })
})
