// Pacing on a fake clock: the minute of the day and the minutes since the last use are passed in,
// with synthetic counts only.
import { describe, expect, it } from 'vitest'
import { minuteOfDay } from '../server/days.ts'
import { pacingFor, type PacingInput } from '../server/pacing.ts'

/** A limit of 5 across a 16-hour waking day, 07:00 to 23:00 (960 minutes). */
const BASE: PacingInput = {
  phase: 'stepping',
  limit: 5,
  count: 0,
  avg7: null,
  prevAvg7: null,
  usualGapMinutes: null,
  minutesSinceLast: null,
  minuteOfDay: 7 * 60,
  wake: { start: 7 * 60, end: 23 * 60 },
}
const pace = (over: Partial<PacingInput>) => pacingFor({ ...BASE, ...over })

describe('pacing for a limit of 5 across a 16-hour day', () => {
  it('is on pace at the start of the day with nothing logged yet', () => {
    expect(pace({})).toEqual({
      state: 'on-pace',
      onPaceInMinutes: 0,
      targetGapMinutes: 192,
      usesLeft: 5,
      wakingMinutesLeft: 960,
      reason: 'On pace: one now keeps today at 1 of 5.',
    })
  })

  it('is ahead of pace at 09:00, one use 30 minutes ago: wait 3h', () => {
    expect(pace({ minuteOfDay: 9 * 60, count: 1, minutesSinceLast: 30 })).toEqual({
      state: 'ahead',
      onPaceInMinutes: 180,
      targetGapMinutes: 210,
      usesLeft: 4,
      wakingMinutesLeft: 840,
      reason: 'Wait 3h to stay on pace: 4 left today across 14h of your day.',
    })
  })

  it('is on pace at 10:30 once the last use was 210 minutes ago', () => {
    const p = pace({ minuteOfDay: 10 * 60 + 30, count: 1, minutesSinceLast: 210 })
    expect([p?.state, p?.onPaceInMinutes, p?.targetGapMinutes]).toEqual(['on-pace', 0, 188])
  })

  it('is past the limit at 5 uses, in counts and against the 7-day average', () => {
    expect(pace({ minuteOfDay: 20 * 60, count: 5, minutesSinceLast: 10 })).toEqual({
      state: 'past-limit',
      onPaceInMinutes: null,
      targetGapMinutes: null,
      usesLeft: 0,
      wakingMinutesLeft: 180,
      reason: "One more makes today 6, 1 over today's limit of 5.",
    })
    expect(pace({ count: 6, avg7: 4.5 })?.reason).toBe(
      "One more makes today 7, 2 over today's limit of 5 and above your 7-day average of 4.5.",
    )
  })

  it('never asks for a wait past the end of the day: the rest of today fits', () => {
    // 22:00, 2 left: the target gap is 30 minutes, and 5 minutes since the last one.
    const late = pace({ minuteOfDay: 22 * 60, count: 3, minutesSinceLast: 5 })
    expect([late?.state, late?.onPaceInMinutes, late?.reason]).toEqual([
      'ahead',
      25,
      'Wait 25 min to stay on pace: 2 left today across 1h of your day.',
    ])
    // A usual gap of 2h on a falling average would run past 23:00.
    const past = pace({
      minuteOfDay: 22 * 60,
      count: 3,
      minutesSinceLast: 5,
      avg7: 4,
      prevAvg7: 5,
      usualGapMinutes: 120,
    })
    expect([past?.state, past?.onPaceInMinutes, past?.reason]).toEqual([
      'on-pace',
      0,
      'On pace: one now keeps today at 4 of 5, at or under your 7-day average of 4, and the rest of today fits under your limit.',
    ])
    const after = pace({ minuteOfDay: 23 * 60 + 30, count: 2, minutesSinceLast: 5 })
    expect([after?.state, after?.wakingMinutesLeft, after?.reason]).toEqual([
      'on-pace',
      0,
      'On pace: one now keeps today at 3 of 5, and the rest of today fits under your limit.',
    ])
  })

  it('keeps at least the usual gap while the average is falling', () => {
    const falling = { count: 1, minuteOfDay: 9 * 60, minutesSinceLast: 30, usualGapMinutes: 300 }
    expect(pace({ ...falling, avg7: 3, prevAvg7: 4 })?.targetGapMinutes).toBe(300)
    expect(pace({ ...falling, avg7: 4, prevAvg7: 4 })?.targetGapMinutes).toBe(210)
  })

  it('counts from the start of the day before it starts, and goes over at a limit of 0', () => {
    const early = pace({ minuteOfDay: 5 * 60, count: 1, minutesSinceLast: 30 })
    expect([early?.state, early?.wakingMinutesLeft, early?.targetGapMinutes]).toEqual([
      'ahead',
      960,
      240,
    ])
    expect(pace({ limit: 0 })?.reason).toBe("One more makes today 1, 1 over today's limit of 0.")
  })

  it('gives no pacing while measuring', () => {
    expect(pace({ phase: 'measuring', limit: null })).toBeNull()
    expect(pace({ phase: 'measuring' })).toBeNull()
  })
})

describe('the minute of the day', () => {
  it("reads the owner's clock in their time zone", () => {
    expect(minuteOfDay(new Date('2026-03-03T00:00:00Z'), 'UTC')).toBe(0)
    expect(minuteOfDay(new Date('2026-03-03T06:30:00Z'), 'Europe/Berlin')).toBe(7 * 60 + 30)
  })
})
