// A synthetic plan and tracker in v0.1's shapes (no one's real plan), and the files v0.1 writes.
import type { LegacyPlan } from '../contract.ts'
import type { LegacyTracker } from '../server/legacy.ts'

export const PLAN: LegacyPlan = {
  split: ['Push', 'Pull', 'Legs', 'Rest'],
  groups: [
    { name: 'Meal 1', items: ['Oats (1 cup)', 'Eggs (3)'] },
    { name: 'Meal 2', items: ['Chicken (6 oz)', 'Rice (1 cup)', 'Greens (optional)'] },
  ],
  pins: [
    { name: 'Vitamin D (1 cap)', days: ['Mon', 'wed', 'Fri'] },
    { name: 'Fish oil (2 caps)', everyDays: 3, start: '2026-02-28' },
  ],
}

/** The week of Monday 2026-03-02, on Wednesday. */
export const TRACKER: LegacyTracker = {
  week: '2026-03-02',
  cur: 'Wed',
  split: { Push: true, Pull: false },
  checks: {
    'Mon|Meal 1|Oats (1 cup)': true,
    'Mon|Meal 1|Eggs (3)': false,
    'Wed|Meal 2|Rice (1 cup)': true,
    'Wed|Pins|Vitamin D (1 cap)': true,
    'Tue|Meal 9|Gone (1)': true,
  },
  perfect: { '2026-03-02': true, '2026-03-03': true },
  times: {
    'Mon|Meal 1|Oats (1 cup)': '2026-03-02T07:30:00',
    'Wed|Meal 2|Rice (1 cup)': '2026-03-04T12:05:09',
    'Wed|Pins|Vitamin D (1 cap)': '2026-03-04T08:00:00',
    'Tue|Meal 9|Gone (1)': '2026-03-03T09:00:00',
  },
  trained: ['Push'],
  left: 1210.5,
  top: 40,
}

export const HISTORY = [
  {
    date: '2026-03-02',
    weekday: 'Mon',
    endedAt: '2026-03-02T22:01:00',
    perfect: true,
    dueCount: 5,
    doneCount: 5,
    missed: [],
    trained: ['Push'],
    items: [
      {
        group: 'Meal 1',
        item: 'Oats (1 cup)',
        due: true,
        checked: true,
        checkedAt: '2026-03-02T07:30:00',
        optional: false,
      },
    ],
  },
]

/** As v0.1's PowerShell writes them: a byte order mark, CRLF, its own spacing. */
export const files = (plan = PLAN, tracker = TRACKER, history: unknown[] = HISTORY) => ({
  'meal-plan.json': `\uFEFF${JSON.stringify(plan, null, 4).replace(/\n/g, '\r\n')}`,
  'meal-tracker.json': `\uFEFF${JSON.stringify(tracker, null, 4).replace(/\n/g, '\r\n')}\r\n`,
  'meal-history.jsonl': history.map((h) => `${JSON.stringify(h)}\r\n`).join(''),
})
