// A synthetic journal, shared by the tests: its rows, and the export files they render to.
// Made-up entries only.
import type { Row } from '../server/files.ts'

/** Rows with v0.1's two saved_at formats, quotes, commas and a correction. */
export const ROWS: Row[] = [
  {
    day: '2025-12-31',
    slot: 1,
    text: 'A quiet evening',
    correction: false,
    savedAt: '2025-12-31T21:00:00.1234567-06:00',
  },
  {
    day: '2026-01-01',
    slot: 1,
    text: 'Coffee with a friend, finally',
    correction: false,
    savedAt: '2026-01-01T08:00:00.1234567-06:00',
  },
  {
    day: '2026-01-01',
    slot: 2,
    text: 'The "big" walk',
    correction: false,
    savedAt: '2026-01-01T08:01:00.123-06:00',
  },
  {
    day: '2026-01-01',
    slot: 1,
    text: 'Coffee with an old friend',
    correction: true,
    savedAt: '2026-01-01T09:00:00.123-06:00',
  },
  {
    day: '2026-01-02',
    slot: 3,
    text: 'Finishing the shelf',
    correction: false,
    savedAt: '2026-01-02T20:00:00.1234567-06:00',
  },
]

export const CSV = [
  'date,number,text,saved_at',
  '2025-12-31,1,"A quiet evening",2025-12-31T21:00:00.1234567-06:00',
  '2026-01-01,1,"Coffee with a friend, finally",2026-01-01T08:00:00.1234567-06:00',
  '2026-01-01,2,"The ""big"" walk",2026-01-01T08:01:00.123-06:00',
  '2026-01-01,1,"(correction) Coffee with an old friend",2026-01-01T09:00:00.123-06:00',
  '2026-01-02,3,"Finishing the shelf",2026-01-02T20:00:00.1234567-06:00',
  '',
].join('\n')

export const MD_2025 = '# Gratitude 2025\n\n## 2025-12-31 Wed\n\n1. A quiet evening\n'
export const MD_2026 = [
  '# Gratitude 2026',
  '',
  '## 2026-01-01 Thu',
  '',
  '1. Coffee with a friend, finally',
  '2. The "big" walk',
  '1. (correction) Coffee with an old friend',
  '',
  '## 2026-01-02 Fri',
  '',
  '3. Finishing the shelf',
  '',
].join('\n')
