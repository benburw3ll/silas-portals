// PC activity's tables, each named "activity_..." (ADR-0012), following the data rules (ADR-0020).
// Every table is class `activity` (ADR-0036 decision 2). After a change, run
// `pnpm --filter @silas/plugin-activity db:generate --name <what-changed>` and commit the new
// folder under migrations/. Never edit a migration that has been merged.
import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/** The owner's groups, such as a focus group and a drift group: a setting. */
export const groups = sqliteTable('activity_groups', {
  id: text('id').primaryKey(),
  label: text('label').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/** The owner's named apps: a label, a group or none, and the executable names it matches. */
export const apps = sqliteTable('activity_apps', {
  id: text('id').primaryKey(),
  label: text('label').notNull(),
  groupId: text('group_id'),
  /** A JSON array of lower-case executable file names, always read whole. */
  exes: text('exes').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/** The one row of settings and of what the last sample left (ids, times and switches only). */
export const state = sqliteTable('activity_state', {
  id: text('id').primaryKey(),
  paused: integer('paused', { mode: 'boolean' }).notNull().default(false),
  titles: integer('titles', { mode: 'boolean' }).notNull().default(false),
  idleAfterMinutes: integer('idle_after_minutes').notNull().default(5),
  /** When the last sample came; null before the first, or after a pause or a delete. */
  lastAt: text('last_at'),
  locked: integer('locked', { mode: 'boolean' }).notNull().default(false),
  idle: integer('idle', { mode: 'boolean' }).notNull().default(false),
  /** The app last in front while active: an app's id or `other`. */
  appId: text('app_id'),
  /** The span still growing, if any. */
  spanId: text('span_id'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/** Raw: window titles, kept only while titles are on, and 24 hours at most. */
export const titles = sqliteTable(
  'activity_titles',
  {
    id: text('id').primaryKey(),
    at: text('at').notNull(),
    title: text('title').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('activity_titles_at').on(t.at)],
)

/** Derived: time in one app while unlocked and not idle, kept 400 days. */
export const spans = sqliteTable(
  'activity_spans',
  {
    id: text('id').primaryKey(),
    appId: text('app_id').notNull(),
    groupId: text('group_id'),
    fromAt: text('from_at').notNull(),
    toAt: text('to_at').notNull(),
    day: text('day').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('activity_spans_day').on(t.day), index('activity_spans_to').on(t.toAt)],
)
