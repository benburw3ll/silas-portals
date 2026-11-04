// Synthetic v0.1 journal files, shared by the tests. Made-up entries only.

/** A CSV as v0.1 appends it: the widget's 'o' saved_at, the hub's, quotes, commas, a correction. */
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
