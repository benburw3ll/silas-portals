// The wording the widget and Telegram share.
import { describe, expect, it } from 'vitest'
import { benefitsFor, clock, duration, ordinal, perDay, shortDay } from '../shared.ts'

describe('shared wording', () => {
  it('writes durations, averages, ordinals, times and days', () => {
    expect([0, 40, 60, 125, 1440, 1500, 2880, 4560].map(duration)).toEqual([
      '0 min',
      '40 min',
      '1h',
      '2h 05m',
      '1 day',
      '1d 1h',
      '2 days',
      '3d 4h',
    ])
    expect([4.64, 5, 0.05].map(perDay)).toEqual(['4.6', '5', '0.1'])
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 101, 111].map(ordinal)).toEqual([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '11th',
      '12th',
      '13th',
      '21st',
      '22nd',
      '101st',
      '111th',
    ])
    expect(clock('2026-03-03T19:12:00Z', 'UTC')).toBe('7:12 PM')
    expect(shortDay('2026-11-10')).toBe('Tue, Nov 10')
  })

  it('splits benefits into earned and ahead', () => {
    const b = (afterMinutes: number) => ({
      afterMinutes,
      kind: 'mental' as const,
      text: `T${String(afterMinutes)}`,
    })
    const list = [b(240), b(15), b(60), b(30), b(1440)]
    expect(benefitsFor(list, 100)).toEqual({
      earned: [b(60), b(30)],
      ahead: [
        { ...b(240), inMinutes: 140 },
        { ...b(1440), inMinutes: 1340 },
      ],
    })
    expect(benefitsFor(list, null)).toEqual({
      earned: [],
      ahead: [
        { ...b(15), inMinutes: 15 },
        { ...b(30), inMinutes: 30 },
        { ...b(60), inMinutes: 60 },
      ],
    })
  })
})
