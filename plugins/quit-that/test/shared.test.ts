// The wording the widget and Telegram share.
import { describe, expect, it } from 'vitest'
import { benefitsFor, clock, clockWithDay, duration, ordinal, perDay, shortDay } from '../shared.ts'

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

  it('gives a past time its day when it is not today (#837)', () => {
    const now = new Date('2026-03-05T02:30:00Z')
    const at = (iso: string) => clockWithDay(iso, 'UTC', now)
    expect(at('2026-03-05T01:10:00Z')).toBe('1:10 AM')
    expect(at('2026-03-04T06:00:00Z')).toBe('yesterday 6:00 AM')
    expect(at('2026-03-02T06:00:00Z')).toBe('Mon 6:00 AM')
    expect(at('2026-02-20T06:00:00Z')).toBe('Feb 20, 6:00 AM')
    // A use a moment past midnight, ahead of a clock that hasn't ticked over yet, is today's.
    const late = new Date('2026-03-04T23:59:50Z')
    expect(clockWithDay('2026-03-05T00:00:10Z', 'UTC', late)).toBe('12:00 AM')
    // Days are the owner's calendar days, not elapsed hours or UTC's: across the short day of a
    // DST change, 23 hours back is two days back.
    const zoned = new Date('2026-03-29T22:30:00Z')
    expect(clockWithDay('2026-03-28T22:30:00Z', 'Europe/Berlin', zoned)).toBe('Sat 11:30 PM')
    expect(clockWithDay('2026-03-29T21:30:00Z', 'Europe/Berlin', zoned)).toBe('yesterday 11:30 PM')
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
