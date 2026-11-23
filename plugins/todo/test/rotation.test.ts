import { describe, expect, it } from 'vitest'
import { ANYWHERE, onToday, pickNext, type RotationTask } from '../server/rotation.ts'

const TODAY = '2026-03-02'
const YESTERDAY = '2026-03-01'
const TOMORROW = '2026-03-03'

let seq = 0
/** A synthetic open task on today, created in order unless told otherwise. */
function task(areaId: string | null, over: Partial<RotationTask> = {}): RotationTask {
  seq += 1
  return {
    id: `t${String(seq).padStart(3, '0')}`,
    areaId,
    repeatDays: null,
    day: TODAY,
    status: 'open',
    notNowOn: null,
    createdAt: `2026-02-01T00:00:${String(seq % 60).padStart(2, '0')}.000Z`,
    ...over,
  }
}

const AREAS = ['a1', 'a2', 'a3', 'a4']
const none = new Map<string, string>()

describe("the next pick from today's list", () => {
  it('never offers the area just worked first while another has tasks', () => {
    const list = [task('a1'), task('a1'), task('a2'), task('a3')]
    const picks = pickNext({
      tasks: list,
      areas: AREAS,
      today: TODAY,
      lastToday: new Map([['a1', `${TODAY}T09:15:00.000Z`]]),
      justWorked: 'a1',
    })
    expect(picks).toHaveLength(3)
    // One from each area before any area twice: the one just worked comes last.
    expect(picks.map((id) => list.find((t) => t.id === id)?.areaId)).toEqual(['a2', 'a3', 'a1'])
  })

  it('offers the area just worked when it is the only one with tasks', () => {
    const list = [task('a1')]
    const picks = pickNext({
      tasks: list,
      areas: AREAS,
      today: TODAY,
      lastToday: new Map([['a1', `${TODAY}T09:15:00.000Z`]]),
      justWorked: 'a1',
    })
    expect(picks).toEqual([list[0]?.id])
  })

  it('rotates to the area whose last block ended longest ago, Anywhere included', () => {
    const list = [task('a1'), task('a2'), task(null)]
    const picks = pickNext({
      tasks: list,
      areas: AREAS,
      today: TODAY,
      lastToday: new Map([
        ['a1', `${TODAY}T08:00:00.000Z`],
        ['a2', `${TODAY}T10:00:00.000Z`],
      ]),
      justWorked: 'a2',
    })
    // Anywhere was not worked today: the oldest; then a1, then a2 (just worked).
    expect(picks.map((id) => list.find((t) => t.id === id)?.areaId ?? ANYWHERE)).toEqual([
      ANYWHERE,
      'a1',
      'a2',
    ])
  })

  it('puts a due chore first in its area, then the oldest, and a task put off today last', () => {
    const old = task('a1')
    const putOff = task('a1', { notNowOn: TODAY })
    const newer = task('a1')
    const chore = task('a1', { repeatDays: 3 })
    const picks = pickNext({
      tasks: [old, putOff, newer, chore],
      areas: AREAS,
      today: TODAY,
      lastToday: none,
      justWorked: null,
      limit: Infinity,
    })
    expect(picks).toEqual([chore.id, old.id, newer.id, putOff.id])
  })

  it("picks only from today's list: today's first, then the carried ones, never a day to come or the Backlog", () => {
    const carried = task('a1', { day: YESTERDAY })
    const planned = task('a2')
    const list = [
      carried,
      planned,
      task('a1', { day: TOMORROW }),
      task('a1', { day: null }),
      task('a1', { status: 'done' }),
    ]
    const running = task('a3')
    const picks = pickNext({
      tasks: [...list, running],
      areas: AREAS,
      today: TODAY,
      lastToday: none,
      justWorked: null,
      exclude: new Set([running.id]),
    })
    expect(picks).toEqual([planned.id, carried.id])
    expect(onToday(carried, TODAY)).toBe(true)
    expect(onToday({ status: 'open', day: null }, TODAY)).toBe(false)
  })
})
