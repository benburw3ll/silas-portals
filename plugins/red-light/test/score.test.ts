// Red Light's score as pure functions over synthetic rows (#491): the period's edges, a day's mark,
// the newest runs, the middle late time and the one way a time red is written.
import { describe, expect, it } from 'vitest'
import { redTime } from '../line.ts'
import {
  addDays,
  dailyLineOf,
  markOf,
  median,
  recentOf,
  rollingOf,
  type Run,
} from '../server/score.ts'

const TODAY = '2026-11-19'
/** A day before noon today: a run with no end that started earlier is lost. */
const OPEN_FROM = '2026-11-18T12:00:00.000Z'
const A = 'example-portal.goalA'
const B = 'example-portal.goalB'

const run = (day: string, outcome: Run['outcome'], over: Partial<Run> = {}): Run => ({
  day,
  nudge: A,
  startedAt: outcome === 'dodged' ? null : `${day}T09:00:00.000Z`,
  endedAt: outcome === null ? null : `${day}T10:00:00.000Z`,
  outcome,
  seconds: outcome === 'fixed' || outcome === 'gave_up' ? 600 : null,
  ...over,
})

describe('the red-light score', () => {
  it('counts 6 days back in the last 7, 7 to 13 back in the 7 before, and 14 back in neither', () => {
    const rows = [
      run(addDays(TODAY, -6), 'dodged'),
      run(addDays(TODAY, -7), 'fixed'),
      run(addDays(TODAY, -13), 'gave_up'),
      run(addDays(TODAY, -14), 'dodged'),
    ]
    const s = rollingOf(rows, TODAY, OPEN_FROM, false)
    expect(s.period).toEqual({ from: '2026-11-13', to: TODAY })
    expect(s.last7).toEqual({ dodged: 1, late: 0, failed: 0, unlit: 0, lateSeconds: null })
    expect(s.previous7).toEqual({ dodged: 0, late: 1, failed: 1 })
    expect(s.days).toHaveLength(14)
    expect(s.days.filter((d) => d.mark !== 'none')).toEqual([
      { day: '2026-11-06', mark: 'failed' },
      { day: '2026-11-12', mark: 'late' },
      { day: '2026-11-13', mark: 'dodged' },
    ])
    // All time counts every run, whatever its day.
    expect(s.allTime).toMatchObject({ dodged: 2, late: 1, failed: 1 })
  })

  it('counts a lost end as failed with no time, an open run in none, and an unlit run apart', () => {
    const rows = [
      run('2026-11-17', null), // started two days ago and never ended: lost
      run(TODAY, null, { nudge: B }), // started this morning: open
      run('2026-11-18', 'unlit', { seconds: 0 }),
    ]
    const s = rollingOf(rows, TODAY, OPEN_FROM, false)
    expect(s.last7).toEqual({ dodged: 0, late: 0, failed: 1, unlit: 1, lateSeconds: null })
    expect(s.recent).toEqual([{ day: '2026-11-17', nudge: A, outcome: 'failed', redSeconds: null }])
    expect(s.days.slice(-3).map((d) => d.mark)).toEqual(['failed', 'none', 'none'])
  })

  it('marks a day by its worst outcome, and red only while its run is open and a light is red', () => {
    const day = [run(TODAY, 'dodged'), run(TODAY, 'fixed', { nudge: B })]
    expect(markOf(day, OPEN_FROM, false)).toBe('late')
    expect(markOf([...day, run(TODAY, 'gave_up')], OPEN_FROM, false)).toBe('failed')
    const open = [run(TODAY, 'gave_up'), run(TODAY, null, { nudge: B })]
    expect(markOf(open, OPEN_FROM, true)).toBe('red')
    expect(markOf(open, OPEN_FROM, false)).toBe('failed')
    expect(markOf([run(TODAY, 'unlit')], OPEN_FROM, true)).toBe('none')
  })

  it('keeps the 10 newest ended runs, newest first by day and then by end', () => {
    const older = Array.from({ length: 11 }, (_, i) => run(addDays(TODAY, -1 - i), 'fixed'))
    const ended = `${TODAY}T11:00:00.000Z`
    const today = [run(TODAY, 'dodged'), run(TODAY, 'gave_up', { nudge: B, endedAt: ended })]
    const recent = recentOf([...older, ...today], OPEN_FROM)
    expect(recent).toHaveLength(10)
    expect(recent.slice(0, 3)).toEqual([
      { day: TODAY, nudge: B, outcome: 'failed', redSeconds: 600 },
      { day: TODAY, nudge: A, outcome: 'dodged', redSeconds: null },
      { day: '2026-11-18', nudge: A, outcome: 'late', redSeconds: 600 },
    ])
    expect(recent.at(-1)?.day).toBe('2026-11-11')
  })

  it('takes the middle late time, the mean of the middle two rounded up for an even count', () => {
    expect(median([])).toBeNull()
    expect(median([300, 60, 900])).toBe(300)
    expect(median([60, 121])).toBe(91)
  })

  it('writes no daily line for a day with only open or unlit runs', () => {
    const open = run(TODAY, null, { startedAt: `${TODAY}T09:00:00.000Z` })
    expect(dailyLineOf([open, run(TODAY, 'unlit', { nudge: B })], TODAY, OPEN_FROM)).toBeNull()
    expect(dailyLineOf([run(TODAY, 'dodged')], TODAY, OPEN_FROM)).toBe(
      'Red lights: 1 dodged, 0 late, 0 failed.',
    )
  })

  it('writes a time red one way: seconds, minutes, hours and minutes, days and hours', () => {
    expect(redTime(40)).toBe('40 s')
    expect(redTime(59 * 60 + 59)).toBe('59 min')
    expect(redTime(3900)).toBe('1 h 05 min')
    expect(redTime(26 * 3600 + 300)).toBe('1 d 2 h')
  })
})
