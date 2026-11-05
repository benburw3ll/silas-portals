// The journal's exports, in v0.1's formats. Synthetic entries only.
import { describe, expect, it } from 'vitest'
import {
  appendReflection,
  renderCsv,
  renderMd,
  renderReflection,
  weekday,
  yearsOf,
} from '../server/files.ts'
import { CSV, MD_2025, MD_2026, ROWS } from './fixtures.ts'

describe('the journal exports', () => {
  it('writes the CSV and each year’s markdown in v0.1’s formats', () => {
    expect(renderCsv(ROWS)).toBe(CSV)
    expect(yearsOf(ROWS)).toEqual(['2025', '2026'])
    expect(renderMd(ROWS, '2025')).toBe(MD_2025)
    expect(renderMd(ROWS, '2026')).toBe(MD_2026)
    expect([weekday('2026-01-01'), weekday('2026-01-04')]).toEqual(['Thu', 'Sun'])
  })

  it("writes a reflection as v0.1's reflection-ai.ps1 does, and appends a second one", () => {
    const md = renderReflection({
      day: '2026-01-02',
      savedLabel: '2026-01-02 7:05 PM',
      count: 4,
      model: 'claude-sonnet-5-5',
      reflection: {
        headline: 'You keep showing up.',
        going_for_you: ['A friend'],
        patterns_to_be_proud_of: ['Finishing things'],
        suggestions: ['Call them again', 'Start the next shelf'],
        note: 'This gets richer as you write.',
      },
    })
    expect(md).toBe(
      [
        '# Reflection 2026-01-02',
        '',
        '_Saved 2026-01-02 7:05 PM · based on 4 entries · claude-sonnet-5-5_',
        '',
        '**You keep showing up.**',
        '',
        '> This gets richer as you write.',
        '',
        '## What you have going for you',
        '',
        '- A friend',
        '',
        '## Patterns to be proud of',
        '',
        '- Finishing things',
        '',
        '## Small next steps',
        '',
        '- Call them again',
        '- Start the next shelf',
        '',
      ].join('\n'),
    )
    expect(appendReflection(null, 'B')).toBe('B')
    expect(appendReflection('A\n', 'B')).toBe('A\n\n---\n\nB')
  })
})
