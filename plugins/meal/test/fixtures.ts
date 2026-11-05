// A synthetic plan and tracker in v0.1's shapes (no one's real plan), and the tables they make.
import type { PluginDb } from '@widgetbutler/sdk'
import { PINS, type Day, type LegacyPlan } from '../contract.ts'
import type { TickRow, TrackerFile } from '../server/export.ts'
import { fromLegacy, type Plan } from '../server/plan.ts'
import { checks, history, perfect, planVersions, state } from '../server/schema.ts'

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
export const TRACKER: TrackerFile = {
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

/** TRACKER's ticks as rows: by item id, or "legacy:<Group>|<Item>" for one the plan lacks. */
export function ticksOf(plan: Plan, tracker: TrackerFile = TRACKER): TickRow[] {
  return Object.entries(tracker.checks).map(([key, done]) => {
    const [day = '', group = '', item = ''] = key.split('|')
    const id =
      group === PINS
        ? plan.pins.find((x) => x.name === item)?.id
        : plan.groups.find((g) => g.name === group)?.items.find((i) => i.text === item)?.id
    return {
      day: day as Day,
      item: id ?? `legacy:${group}|${item}`,
      done,
      checkedAt: tracker.times[key] ?? null,
    }
  })
}

/** The tables as PLAN, TRACKER and HISTORY make them; returns the plan with its ids. */
export function seed(db: PluginDb): Plan {
  const plan = fromLegacy(PLAN, null)
  db.insert(planVersions).values({ savedAt: '2026-03-01T00:00:00.000Z', source: 'pdf', plan }).run()
  const { week, cur, split, trained, left, top } = TRACKER
  db.insert(state).values({ id: 1, week, cur, split, trained, left, top }).run()
  db.insert(checks).values(ticksOf(plan)).run()
  db.insert(perfect)
    .values(Object.keys(TRACKER.perfect).map((date) => ({ date })))
    .run()
  db.insert(history)
    .values(HISTORY.map((record) => ({ date: record.date, record })))
    .run()
  return plan
}
