// The journal's own logic: latest entries, v0.1's tracker and prompt tidying, and the bounded
// reflection input. Synthetic entries only.
import { describe, expect, it } from 'vitest'
import type { Row } from '../server/files.ts'
import {
  addDays,
  latest,
  lineOf,
  REFLECTION_BUDGET,
  reflectionInput,
  slotsOf,
  tidyPrompts,
  tracker,
} from '../server/journal.ts'

const row = (day: string, slot: number, text: string, correction = false): Row => ({
  day,
  slot,
  text,
  correction,
  savedAt: '',
})

describe('the journal', () => {
  const rows = [
    row('2026-01-01', 1, 'first'),
    row('2026-01-01', 2, 'second'),
    row('2026-01-01', 1, 'first again', true),
    row('2026-01-02', 1, 'a'),
    row('2026-01-02', 2, 'b'),
    row('2026-01-02', 3, 'c'),
    row('2026-01-04', 2, 'later'),
  ]

  it('keeps the latest text for each day and slot', () => {
    expect(latest(rows)).toEqual([
      { date: '2026-01-01', number: 1, text: 'first again' },
      { date: '2026-01-01', number: 2, text: 'second' },
      { date: '2026-01-02', number: 1, text: 'a' },
      { date: '2026-01-02', number: 2, text: 'b' },
      { date: '2026-01-02', number: 3, text: 'c' },
      { date: '2026-01-04', number: 2, text: 'later' },
    ])
    expect(slotsOf(rows, '2026-01-01')).toEqual(['first again', 'second', null])
  })

  it("counts lists, things, full days and the streak as v0.1's Stats()", () => {
    expect(tracker(rows, '2026-01-04')).toEqual({ lists: 3, things: 6, full: 1, streak: 1 })
    expect(tracker(rows, '2026-01-03').streak).toBe(2)
    expect(tracker(rows, '2026-01-06').streak).toBe(0)
  })

  it("tidies Claude's prompts as gratitude-ai.ps1 does", () => {
    expect(
      tidyPrompts([
        'A strength that got you through?',
        '  Someone who showed up...',
        'A win you had today.',
        'one more',
      ]),
    ).toEqual([
      'A strength that got you through…',
      'Someone who showed up…',
      'A win you had today…',
    ])
    expect(tidyPrompts(['x'.repeat(60), 'ok then', 'fine then'])?.[0]).toBe(`${'x'.repeat(48)}…`)
    expect(tidyPrompts(['ab', 'one prompt', 'two prompt'])).toBeNull()
  })
})

describe('the reflection input', () => {
  it('stays within its budget and keeps the newest entries, however long the journal gets', () => {
    const many = Array.from({ length: 2000 }, (_, i) =>
      row(
        addDays('2020-01-01', Math.floor(i / 3)),
        (i % 3) + 1,
        `entry number ${String(i)} ${'x'.repeat(60)}`,
      ),
    )
    const input = reflectionInput(many, '2021-10-30')
    const chars = input.entries.reduce((n, e) => n + lineOf(e).length + 1, 0)
    expect(input.total).toBe(2000)
    expect(input.entries.length).toBeLessThanOrEqual(REFLECTION_BUDGET.entries)
    expect(chars).toBeLessThanOrEqual(REFLECTION_BUDGET.chars)
    expect(input.entries.at(-1)?.text).toContain('entry number 1999 ')
    expect(input.stats).toMatchObject({ days: 667, entries: 2000, since: '2020-01-01' })
  })

  it('takes everything from a short journal, and leaves out blank entries', () => {
    const input = reflectionInput(
      [row('2026-01-01', 1, 'a'), row('2026-01-01', 2, '  ')],
      '2026-01-01',
    )
    expect(input.entries).toEqual([{ date: '2026-01-01', number: 1, text: 'a' }])
    expect(input.total).toBe(1)
  })
})
