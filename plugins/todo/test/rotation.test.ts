import { describe, expect, it } from 'vitest'
import { MAX_LANES } from '../contract.ts'
import {
  ANYWHERE,
  autoLanes,
  inPool,
  notNow,
  pickNext,
  type RotationTask,
} from '../server/rotation.ts'

const TODAY = '2026-03-02'
const TOMORROW = '2026-03-03'

let seq = 0
/** A synthetic open task, created in order unless told otherwise. */
function task(areaId: string | null, over: Partial<RotationTask> = {}): RotationTask {
  seq += 1
  return {
    id: `t${String(seq).padStart(3, '0')}`,
    areaId,
    repeatDays: null,
    notBefore: null,
    status: 'open',
    stuck: false,
    notNowOn: null,
    createdAt: `2026-02-01T00:00:${String(seq % 60).padStart(2, '0')}.000Z`,
    ...over,
  }
}

const areas = ['a1', 'a2', 'a3', 'a4', 'a5'].map((id, sort) => ({ id, sort }))
const none = new Map<string, string>()

describe("today's lanes", () => {
  it('takes at most three areas, a due chore first, then the least recently worked', () => {
    const list = [
      task('a1'),
      task('a2'),
      task('a3'),
      task('a4', { repeatDays: 7 }),
      task('a5', { notBefore: TOMORROW }), // resting: a5 has nothing in the pool
    ]
    const worked = new Map([
      ['a1', '2026-03-01'],
      ['a2', '2026-02-20'],
    ])
    const lanes = autoLanes(areas, list, worked, TODAY)
    expect(lanes).toHaveLength(MAX_LANES)
    // a4 has a chore due; a3 was never worked; a2 longer ago than a1.
    expect(lanes).toEqual(['a4', 'a3', 'a2'])
  })
})

describe('the next pick', () => {
  it('never offers the area just worked first while another has tasks', () => {
    const list = [task('a1'), task('a1'), task('a2'), task('a3')]
    const picks = pickNext({
      tasks: list,
      lanes: ['a1', 'a2', 'a3'],
      today: TODAY,
      lastToday: new Map([['a1', `${TODAY}T09:15:00.000Z`]]),
      justWorked: 'a1',
    })
    expect(picks).toHaveLength(3)
    expect(list.find((t) => t.id === picks[0])?.areaId).not.toBe('a1')
    // One from each lane before any lane twice: the one just worked comes last.
    expect(picks.map((id) => list.find((t) => t.id === id)?.areaId)).toEqual(['a2', 'a3', 'a1'])
  })

  it('offers the area just worked when it is the only one with tasks', () => {
    const list = [task('a1')]
    const picks = pickNext({
      tasks: list,
      lanes: ['a1', 'a2'],
      today: TODAY,
      lastToday: new Map([['a1', `${TODAY}T09:15:00.000Z`]]),
      justWorked: 'a1',
    })
    expect(picks).toEqual([list[0]?.id])
  })

  it('rotates to the lane whose last block ended longest ago, Anywhere included', () => {
    const list = [task('a1'), task('a2'), task(null)]
    const picks = pickNext({
      tasks: list,
      lanes: ['a1', 'a2'],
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
      lanes: ['a1'],
      today: TODAY,
      lastToday: none,
      justWorked: null,
    })
    expect(picks).toEqual([chore.id, old.id, newer.id])
  })

  it('leaves out tasks outside the lanes, resting, stuck, done or running', () => {
    const keep = task('a1')
    const list = [
      keep,
      task('a4'), // not in today's lanes
      task('a1', { notBefore: TOMORROW }),
      task('a1', { stuck: true }),
      task('a1', { status: 'done' }),
    ]
    const running = task('a1')
    const picks = pickNext({
      tasks: [...list, running],
      lanes: ['a1'],
      today: TODAY,
      lastToday: none,
      justWorked: null,
      exclude: new Set([running.id]),
    })
    expect(picks).toEqual([keep.id])
  })
})

describe('Not now', () => {
  const fresh = { notNowOn: null, notNowCount: 0, skipDays: 0, stuck: false, notBefore: null }

  it('rests a task until tomorrow at the third in a day, counting the day once', () => {
    let s = notNow(fresh, TODAY, TOMORROW)
    s = notNow(s, TODAY, TOMORROW)
    expect(s).toMatchObject({ notNowCount: 2, skipDays: 1, notBefore: null })
    s = notNow(s, TODAY, TOMORROW)
    expect(s).toMatchObject({ notNowCount: 3, skipDays: 1, notBefore: TOMORROW, stuck: false })
  })

  it('moves a task put off on three different days to the Stuck shelf, out of the pool', () => {
    let s = notNow(fresh, '2026-03-01', '2026-03-02')
    s = notNow(s, '2026-03-02', '2026-03-03')
    expect(s.stuck).toBe(false)
    s = notNow(s, '2026-03-04', '2026-03-05')
    expect(s).toMatchObject({ skipDays: 3, stuck: true })
    expect(inPool(task('a1', { stuck: s.stuck }), '2026-03-04')).toBe(false)
  })
})
