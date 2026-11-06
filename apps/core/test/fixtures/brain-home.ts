// A fixture home for the proof of the brain (#207): two weeks of synthetic data in three portals
// that make one question together (a habit, the meal plan and the scale), plus a fourth portal
// the question doesn't touch. Every value is made up. On the days the owner had more than the
// habit's limit, the meal plan slipped; the scale went down slowly either way.
//
// The rows are written in each plugin's own table shapes, as the plugins' actions would leave
// them: Quit That's entries per decision, meal's history record per ended day (from its own
// End day code) and ticks by weekday for the week in progress, one weigh-in a day in lbs.
import type { PluginDb } from '@silas/sdk'
import { entries as gratitude } from '../../../../plugins/gratitude/server/schema.ts'
import { fromLegacy, type Plan } from '../../../../plugins/meal/server/plan.ts'
import {
  checks,
  history,
  perfect,
  planVersions,
  state,
} from '../../../../plugins/meal/server/schema.ts'
import { endOfDay, mondayOf, weekdayOf } from '../../../../plugins/meal/server/week.ts'
import { entries as habitLog, habits } from '../../../../plugins/quit-that/server/schema.ts'
import { entries as weighIns } from '../../../../plugins/weight/server/schema.ts'

/** The owner's day "now", a Friday, in UTC (the test owner's zone). */
export const TODAY = '2030-03-15'
export const NOW = new Date(`${TODAY}T18:00:00.000Z`)

/** The one question, which names all three portals ("Zorbles" is the habit's name). */
export const QUESTION =
  'This past week, did my Zorbles slips line up with my meal plan, and did my weight move?'

/** The three portals it touches, in the plugins' order, by id and by the name the owner sees. */
export const TOUCHED = [
  { id: 'meal', name: 'Meal' },
  { id: 'quit-that', name: 'Quit That' },
  { id: 'weight', name: 'Weight' },
] as const

/** The habit, with a limit of 2 a day for the whole fortnight. */
export const HABIT = { id: 'hab0zorb', name: 'Zorbles', limit: 2 } as const

/** Six foods a day count; the optional one doesn't. */
export const PLAN = {
  split: ['Push', 'Pull', 'Rest'],
  groups: [
    { name: 'Meal 1', items: ['Oats (1 cup)', 'Eggs (3)'] },
    { name: 'Meal 2', items: ['Chicken (6 oz)', 'Rice (1 cup)', 'Greens (optional)'] },
    { name: 'Meal 3', items: ['Salmon (5 oz)', 'Potatoes (1 cup)'] },
  ],
  pins: [],
}
export const MEAL_ITEMS = 6

export interface FixtureDay {
  day: string
  /** Zorbles had, and urges waited out. */
  had: number
  waited: number
  /** Meal items checked off, of MEAL_ITEMS. */
  meal: number
  /** The weigh-in, in lbs; null for none that day. */
  lbs: number | null
}

/** Two weeks of ended days, oldest first; then today, still going. */
export const DAYS: readonly FixtureDay[] = [
  { day: '2030-03-01', had: 1, waited: 2, meal: 6, lbs: 182.4 },
  { day: '2030-03-02', had: 0, waited: 3, meal: 6, lbs: 182.2 },
  { day: '2030-03-03', had: 4, waited: 0, meal: 3, lbs: 182.6 },
  { day: '2030-03-04', had: 1, waited: 1, meal: 6, lbs: 182.0 },
  { day: '2030-03-05', had: 3, waited: 0, meal: 4, lbs: 182.2 },
  { day: '2030-03-06', had: 1, waited: 2, meal: 6, lbs: null },
  { day: '2030-03-07', had: 0, waited: 2, meal: 6, lbs: 181.6 },
  { day: '2030-03-08', had: 1, waited: 1, meal: 5, lbs: 181.4 },
  { day: '2030-03-09', had: 4, waited: 0, meal: 3, lbs: 181.8 },
  { day: '2030-03-10', had: 1, waited: 2, meal: 6, lbs: 181.4 },
  { day: '2030-03-11', had: 3, waited: 1, meal: 4, lbs: 181.6 },
  { day: '2030-03-12', had: 0, waited: 3, meal: 6, lbs: null },
  { day: '2030-03-13', had: 4, waited: 0, meal: 3, lbs: 181.4 },
  { day: '2030-03-14', had: 1, waited: 1, meal: 6, lbs: 180.8 },
  { day: TODAY, had: 1, waited: 1, meal: 2, lbs: 180.6 },
]

/** The past week a turn's daily lines cover (TURN_DAYS before today), newest first. */
export const PAST_WEEK = DAYS.filter((d) => d.day < TODAY)
  .slice(-7)
  .reverse()

const at = (day: string, hour: number) => `${day}T${String(hour).padStart(2, '0')}:00:00.000Z`

/** The first `n` foods of the plan that count, ticked, the rest not. */
function ticks(plan: Plan, n: number) {
  const foods = plan.groups.flatMap((g) => g.items).filter((i) => !/optional/i.test(i.text))
  return new Map(foods.map((f, k) => [f.id, { done: k < n, checkedAt: null }]))
}

const DAY_MS = 86_400_000
const dayMs = (day: string) => Date.parse(`${day}T00:00:00.000Z`)

/** `day` moved by `by` days. */
const moved = (day: string, by: number) =>
  new Date(dayMs(day) + by * DAY_MS).toISOString().slice(0, 10)

/**
 * Writes the fixture's rows into a home's plugin tables. With `today`, every day moves so that
 * the fixture's today is that day: `pnpm dev:fixture` loads it into a dev home that way, so a
 * live check asks about the real past week. The test keeps TODAY.
 */
export async function seedBrainHome(db: PluginDb, today: string = TODAY): Promise<void> {
  const by = Math.round((dayMs(today) - dayMs(TODAY)) / DAY_MS)
  const days = DAYS.map((d) => ({ ...d, day: moved(d.day, by) }))
  const before = moved('2030-02-28', by)
  const plan = fromLegacy(PLAN, null)
  const ended = days.filter((d) => d.day < today)
  if (!days.some((d) => d.day === today)) throw new Error('the fixture has no today')
  const week = mondayOf(today)
  const records = ended.map((d) =>
    endOfDay({
      plan,
      week: mondayOf(d.day),
      cur: weekdayOf(d.day),
      ticks: ticks(plan, d.meal),
      trained: [],
      endedAt: `${d.day}T22:00:00`,
    }),
  )
  // The week in progress keeps its ticks by weekday, its ended days' and today's.
  const thisWeek = days.filter((d) => d.day >= week)
  await db.batch([
    db.insert(planVersions).values({ savedAt: at(before, 9), source: 'pdf', plan }),
    db.insert(state).values({
      id: 1,
      week,
      cur: weekdayOf(today),
      split: {},
      trained: [],
      left: null,
      top: null,
    }),
    db.insert(checks).values(
      thisWeek.flatMap((d) =>
        [...ticks(plan, d.meal)].map(([item, t]) => ({
          day: weekdayOf(d.day),
          item,
          done: t.done,
          checkedAt: null,
        })),
      ),
    ),
    db.insert(history).values(records.map((r) => ({ date: r.record.date, record: r.record }))),
    db
      .insert(perfect)
      .values(records.filter((r) => r.perfect).map((r) => ({ date: r.record.date }))),
    db.insert(habits).values({
      id: HABIT.id,
      name: HABIT.name,
      aliases: [],
      sort: 0,
      startLimit: HABIT.limit,
      goal: 0,
      stepBy: 1,
      // No step down inside the fixture's fortnight.
      stepEveryDays: 30,
      planStart: days[0]?.day ?? today,
      benefits: [],
      freshAi: false,
      createdAt: at(before, 9),
      archivedAt: null,
    }),
    // Urges waited out in the morning, Zorbles had from noon.
    db.insert(habitLog).values(
      days.flatMap((d) =>
        [
          ...Array.from({ length: d.waited }, (_, k) => ['waited', 8 + k] as const),
          ...Array.from({ length: d.had }, (_, k) => ['had', 12 + k] as const),
        ].map(([kind, hour]) => ({
          habitId: HABIT.id,
          kind,
          at: at(d.day, hour),
          day: d.day,
          checkInId: null,
          createdAt: at(d.day, hour),
        })),
      ),
    ),
    db.insert(weighIns).values(
      days.flatMap((d) =>
        d.lbs === null
          ? []
          : [
              {
                day: d.day,
                lbs: d.lbs,
                loggedAt: at(d.day, 7),
                loggedAtText: `${d.day}T07:00:00`,
              },
            ],
      ),
    ),
    // The portal the question doesn't touch: a journal line most days.
    db.insert(gratitude).values(
      days
        .filter((_, k) => k % 3 !== 0)
        .map((d) => ({
          day: d.day,
          slot: 1,
          text: 'A synthetic entry.',
          correction: false,
          savedAt: at(d.day, 21),
          savedAtText: `${d.day}T21:00:00`,
        })),
    ),
  ])
}

/** Every number in a text, as a number ("180.80" is 180.8); a date's year, month and day too. */
const numbers = (s: string): string[] =>
  [...s.replace(/(\d{4})-(\d{2})-(\d{2})/g, '$1 $2 $3').matchAll(/\d+(?:\.\d+)?/g)].map((m) =>
    String(Number(m[0])),
  )

/**
 * The figures in an answer that none of `sources` (the tool results and the daily lines Silas
 * was given) holds, so an answer can be checked for numbers it made up. A coarse check: a small
 * number that is held anywhere passes.
 */
export function figuresNotIn(answer: string, sources: readonly string[]): string[] {
  const held = new Set(sources.flatMap(numbers))
  return [...new Set(numbers(answer))].filter((n) => !held.has(n))
}
