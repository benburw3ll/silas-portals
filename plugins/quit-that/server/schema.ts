// Quit That's tables (ADR-0012, ADR-0013: the database is the only copy). After a change run
// `pnpm --filter @silas/plugin-quit-that db:generate --name <what-changed>` and commit the
// new folder under migrations/. Never edit a migration that has been merged.
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

/** A benefit of waiting, from the moment of the last use. */
export interface BenefitRow {
  afterMinutes: number
  kind: 'mental' | 'physical'
  text: string
}

/** One habit the owner is quitting or cutting down on, with its step-down plan. */
export const habits = sqliteTable('quit_that_habits', {
  /** A short random id; buttons and Telegram commands carry it, never the name. */
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** Other words that, sent alone to the bot, start a check-in. */
  aliases: text('aliases', { mode: 'json' }).$type<string[]>().notNull(),
  sort: integer('sort').notNull(),
  /** The first daily limit; null measures a baseline week first. */
  startLimit: integer('start_limit'),
  goal: integer('goal').notNull(),
  stepBy: integer('step_by').notNull(),
  stepEveryDays: integer('step_every_days').notNull(),
  /** The owner's day the plan started; a plan change restarts it. */
  planStart: text('plan_start').notNull(),
  benefits: text('benefits', { mode: 'json' }).$type<BenefitRow[]>().notNull(),
  /** A fresh AI take on every check-in, instead of only on request. */
  freshAi: integer('fresh_ai', { mode: 'boolean' }).notNull(),
  /** The owner's waking day for pacing, in minutes after midnight: 07:00 to 23:00 by default. */
  wakeStart: integer('wake_start').notNull().default(420),
  wakeEnd: integer('wake_end').notNull().default(1380),
  createdAt: text('created_at').notNull(),
  archivedAt: text('archived_at'),
})

/** One decision: had one, or waited out the urge. */
export const entries = sqliteTable(
  'quit_that_entries',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    habitId: text('habit_id')
      .notNull()
      .references(() => habits.id),
    kind: text('kind', { enum: ['had', 'waited'] }).notNull(),
    /** When it happened, in UTC. */
    at: text('at').notNull(),
    /** The owner's day it happened on. */
    day: text('day').notNull(),
    /** The check-in it answers, so the same decision is never logged twice. */
    checkInId: text('check_in_id'),
    /** When it was logged, in UTC: undo works for a while after this. */
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('quit_that_entries_check_in').on(t.habitId, t.checkInId),
    index('quit_that_entries_habit_day').on(t.habitId, t.day),
  ],
)
