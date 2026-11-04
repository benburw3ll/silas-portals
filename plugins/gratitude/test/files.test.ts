// v0.1's journal files, read and written byte for byte. Synthetic entries only.
import { describe, expect, it } from 'vitest'
import {
  appendReflection,
  compareFiles,
  parseCsv,
  renderCsv,
  renderMd,
  renderReflection,
  weekday,
  yearsOf,
} from '../server/files.ts'
import { CSV, MD_2025, MD_2026 } from './fixtures.ts'

describe('the v0.1 journal files', () => {
  it('reads every row in order, corrections marked', () => {
    const rows = parseCsv(CSV)
    expect(rows).toHaveLength(5)
    expect(rows[2]).toEqual({
      day: '2026-01-01',
      slot: 2,
      text: 'The "big" walk',
      correction: false,
      savedAt: '2026-01-01T08:01:00.123-06:00',
    })
    expect(rows[3]).toMatchObject({ slot: 1, text: 'Coffee with an old friend', correction: true })
  })

  it('writes the CSV and each year’s markdown back byte for byte', () => {
    const rows = parseCsv(CSV)
    expect(renderCsv(rows)).toBe(CSV)
    expect(yearsOf(rows)).toEqual(['2025', '2026'])
    expect(renderMd(rows, '2025')).toBe(MD_2025)
    expect(renderMd(rows, '2026')).toBe(MD_2026)
    expect([weekday('2026-01-01'), weekday('2026-01-04')]).toEqual(['Thu', 'Sun'])
  })

  it('skips rows with a bad date or slot, and reads a BOM and CRLF', () => {
    const text =
      '\uFEFFsaved_at,text,number,date\r\nx,"ok",2,2026-01-05\r\ny,"no",4,2026-01-05\r\nz,"no",1,2026-13-01\r\n'
    expect(parseCsv(text)).toEqual([
      { day: '2026-01-05', slot: 2, text: 'ok', correction: false, savedAt: 'x' },
    ])
  })

  it('compares its rendering with v0.1’s files, naming the days that differ', () => {
    const rows = parseCsv(CSV)
    const md = new Map([
      ['2025', MD_2025],
      ['2026', MD_2026],
    ])
    expect(compareFiles({ csv: CSV, md }, rows)).toEqual({ same: true, days: [] })
    const edited = new Map(md).set(
      '2026',
      MD_2026.replace('Finishing the shelf', 'Finished the shelf'),
    )
    expect(compareFiles({ csv: CSV, md: edited }, rows)).toEqual({
      same: false,
      days: ['2026-01-02'],
    })
    const missing = new Map<string, string | null>(md).set('2025', null)
    expect(compareFiles({ csv: CSV, md: missing }, rows)).toEqual({
      same: false,
      days: ['2025-12-31'],
    })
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
