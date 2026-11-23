// Birthday maths and day words (../dates.ts), shared by the server, the widget and the texts.
// Invented people only; "today" is always an argument, the owner's day.
import { describe, expect, it } from 'vitest'
import type { Birthday, Person } from '../contract.ts'
import {
  birthdayIn,
  birthdayLabel,
  dailyLine,
  daysBetween,
  fullDay,
  nextBirthday,
  shortDay,
  turns,
  upcomingBirthdays,
} from '../dates.ts'

let seq = 0
const person = (name: string, birthday: Birthday | null, over: Partial<Person> = {}): Person => ({
  id: `p${String(++seq)}`,
  name,
  nickname: null,
  circleId: null,
  circle: null,
  howMet: null,
  metOn: null,
  birthday,
  remind: true,
  source: 'widget',
  archivedAt: null,
  createdAt: '2030-01-01T00:00:00.000Z',
  updatedAt: '2030-01-01T00:00:00.000Z',
  ...over,
})
const bday = (month: number, day: number, year: number | null = null): Birthday => ({
  month,
  day,
  year,
})

describe('birthday maths', () => {
  it('moves a 29 February birthday to 28 February in a year without one, not in a leap year', () => {
    expect(birthdayIn(bday(2, 29), 2027)).toBe('2027-02-28')
    expect(birthdayIn(bday(2, 29), 2028)).toBe('2028-02-29')
    expect(nextBirthday(bday(2, 29), '2027-02-28')).toBe('2027-02-28')
    expect(nextBirthday(bday(2, 29), '2027-03-01')).toBe('2028-02-29')
    expect(daysBetween('2027-12-31', '2028-01-01')).toBe(1)
  })

  it('gives the age turned only with a year', () => {
    expect(turns(bday(4, 15, 1990), '2031-04-15')).toBe(41)
    expect(turns(bday(4, 15), '2031-04-15')).toBeNull()
  })

  it('puts today first, then the nearest, then by name, and leaves out archived people', () => {
    const people = [
      person('Person B', bday(6, 12)),
      person('Person Z', bday(6, 10, 1990)),
      person('Person A', bday(6, 12)),
      person('Person D', bday(6, 10), { archivedAt: '2031-01-01T00:00:00.000Z' }),
      person('Person E', bday(8, 1)),
      person('Person F', null),
    ]
    expect(upcomingBirthdays(people, '2031-06-10', 30)).toEqual([
      { personId: people[1]?.id, name: 'Person Z', on: '2031-06-10', inDays: 0, turns: 41 },
      { personId: people[2]?.id, name: 'Person A', on: '2031-06-12', inDays: 2, turns: null },
      { personId: people[0]?.id, name: 'Person B', on: '2031-06-12', inDays: 2, turns: null },
    ])
    // Past this year's day, the birthday comes next year.
    expect(upcomingBirthdays([person('Person G', bday(6, 9))], '2031-06-10', 366)[0]).toMatchObject(
      { on: '2032-06-09', inDays: 365 },
    )
  })
})

describe('daily line', () => {
  it('names today, then the next within 30 days, else nothing', () => {
    const today = [person('Person A', bday(6, 10, 1990)), person('Person B', bday(6, 10))]
    expect(dailyLine(today, '2031-06-10')).toBe('Birthday today: Person A (turns 41) · Person B')
    expect(dailyLine([person('Person C', bday(6, 11))], '2031-06-10')).toBe(
      'Next birthday: Person C in 1 day',
    )
    expect(dailyLine([person('Person C', bday(6, 22))], '2031-06-10')).toBe(
      'Next birthday: Person C in 12 days',
    )
    expect(dailyLine([person('Person C', bday(7, 20))], '2031-06-10')).toBeNull()
  })

  it('keeps whole names within 140 characters', () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      person(`Person With A Long Name ${String(i + 1)}`, bday(6, 10)),
    )
    const line = dailyLine(many, '2031-06-10') ?? ''
    expect(line.length).toBeLessThanOrEqual(140)
    expect(line).toMatch(/^Birthday today: Person With A Long Name 1 · .* · \+\d+ more$/)
  })
})

describe('day words', () => {
  it('writes a coming day, a full day and a birthday', () => {
    expect(shortDay('2026-11-29')).toBe('Sun 29 Nov')
    expect(fullDay('2026-11-20')).toBe('20 Nov 2026')
    expect(birthdayLabel(bday(4, 15))).toBe('15 Apr')
    expect(birthdayLabel(bday(4, 15, 1990))).toBe('15 Apr 1990')
  })
})
