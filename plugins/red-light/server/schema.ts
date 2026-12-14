// Red Light's table, named "red_light_..." (ADR-0012), following the data rules (ADR-0020).
// After a change, run `pnpm --filter @silas/plugin-red-light db:generate --name <what-changed>` and
// commit the new folder under migrations/. Never edit a migration that has been merged.
import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const OUTCOMES = ['dodged', 'fixed', 'gave_up', 'unlit'] as const

/**
 * One row per lock nudge, its goal's key and its day (#491, #1476): dodged (never started), open
 * (started, outcome null), fixed or gave up (ended, with its red seconds). Ids, days, times and
 * numbers only.
 */
export const runs = sqliteTable(
  'red_light_runs',
  {
    /** The nudge's own day, from core's event. */
    day: text('day').notNull(),
    /** The nudge's name and its portal's id, as core's events carry them. */
    nudge: text('nudge').notNull(),
    /**
     * The owner goal's key for a goal's run (ADR-0094: one run per goal of an `ownerGoals`
     * nudge, such as a Daily item), '' for a nudge's own run.
     */
    key: text('key').notNull().default(''),
    portal: text('portal').notNull(),
    /** Null for a dodge, which never started. */
    startedAt: text('started_at'),
    endedAt: text('ended_at'),
    /** Null while open. */
    outcome: text('outcome', { enum: OUTCOMES }),
    /** The red seconds of a fixed or given-up run; null for a dodge or an open run. */
    seconds: integer('seconds'),
    /** The owner asked for a hint while it was open. Unused since the hint went (#588); kept. */
    hinted: integer('hinted', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.nudge, t.key, t.day] }), index('red_light_runs_day').on(t.day)],
)
