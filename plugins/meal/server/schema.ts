// Meal's tables (ADR-0012), holding what v0.1 keeps in data\meal-plan.json, meal-tracker.json and
// meal-history.jsonl. Items and pins get stable ids, so ticks follow an item when it moves to
// another meal or survives an AI edit, instead of v0.1's "Day|Group|Item" text keys.
import { index, integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { ExtraFood } from '../contract.ts'

/** Every plan the owner has had, newest last: v0.1's .bak files, kept in the database. */
export const planVersions = sqliteTable('meal_plan_versions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  /** UTC. */
  savedAt: text('saved_at').notNull(),
  /** "legacy" (imported from v0.1), "pdf", "edit" or "move". */
  source: text('source').notNull(),
  /** The plan, with ids (server/plan.ts), as JSON. */
  plan: text('plan', { mode: 'json' }).notNull(),
})

/** The week in progress (one row): v0.1's meal-tracker.json without its ticks. */
export const state = sqliteTable('meal_state', {
  id: integer('id').primaryKey(),
  /** The Monday it starts on (YYYY-MM-DD). */
  week: text('week').notNull(),
  /** The meal day in progress, "Mon".."Sun"; it only moves on End day. */
  cur: text('cur').notNull(),
  /** Split chips by name, as v0.1 keeps them (false ones too). */
  split: text('split', { mode: 'json' }).$type<Record<string, boolean>>().notNull(),
  /** Split days trained on the meal day in progress, in order. */
  trained: text('trained', { mode: 'json' }).$type<string[]>().notNull(),
  /** v0.1's window place, kept for the tracker export. */
  left: real('left'),
  top: real('top'),
})

/**
 * Ticks for the week in progress: one row per day and item (or pin), done or not, as v0.1 keeps
 * unticked cells too. `item` is an item or pin id; a v0.1 tick the plan no longer has keeps its
 * text as "legacy:<Group>|<Item>". Cleared when the week rolls over.
 */
export const checks = sqliteTable(
  'meal_checks',
  {
    day: text('day').notNull(),
    item: text('item').notNull(),
    done: integer('done', { mode: 'boolean' }).notNull(),
    /** When it was ticked, in the owner's local time as v0.1 writes it ("2026-11-04T08:12:33"). */
    checkedAt: text('checked_at'),
  },
  (t) => [primaryKey({ columns: [t.day, t.item] })],
)

/** Days ended, one per line of v0.1's meal-history.jsonl, in order. */
export const history = sqliteTable('meal_history', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  date: text('date').notNull(),
  /** The line's record, as JSON. */
  record: text('record', { mode: 'json' }).notNull(),
})

/** Perfect days (YYYY-MM-DD): v0.1's tracker "perfect" map, which the streak counts. */
export const perfect = sqliteTable('meal_perfect', {
  date: text('date').primaryKey(),
})

/**
 * A past day's training put right (meal.train with a date, or the calendar's chips) on a day
 * with no history record: the owner forgot it, or it came before the training log. One row a meal
 * day (YYYY-MM-DD), the training as the state row's `trained` keeps it; clearing it deletes the
 * row. Kept apart from meal_history so the day still reads as not tracked for food: the calendar's
 * days and its training counts read it, the stats, the perfect days and the streak never do. A day
 * with a record keeps its training in the record instead.
 */
export const training = sqliteTable('meal_training', {
  date: text('date').primaryKey(),
  trained: text('trained', { mode: 'json' }).$type<string[]>().notNull(),
  /** UTC. */
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/**
 * Fail days: the meal days the owner counted as off the plan (the widget's Fail button,
 * meal.fail_day or /failday), one row a day by the meal day's date (YYYY-MM-DD). A fail day is
 * never perfect. Taking it back deletes its row.
 */
export const failDays = sqliteTable('meal_fail_days', {
  date: text('date').primaryKey(),
  /** Extra food made it one, so a cheat meal can undo it; false when the owner marked the day. */
  byExtras: integer('by_extras', { mode: 'boolean' }).notNull().default(true),
  /** UTC. */
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/**
 * Extra food: what the owner ate that isn't on the plan (the widget's Extra food box,
 * meal.add_extra or /extra), a row each, kept for good so the extras can be analysed once more
 * days are tracked. `day` is the meal day it counts on (YYYY-MM-DD). A day with any that isn't a
 * cheat meal ends as a fail day (End day and the 04:00 turn mark it); removing one deletes its row.
 */
export const extras = sqliteTable(
  'meal_extras',
  {
    /** A UUIDv7. */
    id: text('id').primaryKey(),
    day: text('day').notNull(),
    /** The food in the owner's words, amount included. */
    food: text('food').notNull(),
    /** Why, when the owner said: one of the contract's EXTRA_REASONS. */
    reason: text('reason'),
    /** When it was eaten, UTC; null when it was put on a past day with no time said. */
    eatenAt: text('eaten_at'),
    /** The owner's allowed cheat meal: it never makes its day a fail day. Set as it is logged. */
    cheat: integer('cheat', { mode: 'boolean' }).notNull().default(false),
    /**
     * The foods in the owner's words with their estimated calories (server/estimate.ts): null
     * until estimated, empty when the words hold no food.
     */
    foods: text('foods', { mode: 'json' }).$type<ExtraFood[]>(),
    /** UTC. */
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('meal_extras_day').on(t.day)],
)
