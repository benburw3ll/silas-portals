// Money's table (ADR-0012), following the data rules (ADR-0020); class finance. After a change,
// run `pnpm --filter @silas/plugin-money db:generate --name <what-changed>` and commit the new
// folder under migrations/. Never edit a migration that has been merged.
import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/**
 * One row per amount the owner sent. It is written before the site is asked, and its id goes
 * along, so trying it again can never count it twice.
 */
export const cashIn = sqliteTable(
  'money_cash_in',
  {
    /** A UUIDv7; the site keeps the entry under the same id. */
    id: text('id').primaryKey(),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull(),
    /** The owner's day (ctx.dayOf()) the message came in. */
    day: text('day').notNull(),
    state: text('state', { enum: ['sent', 'waiting', 'undone'] }).notNull(),
    /** Why the site doesn't have a waiting one yet; null otherwise. */
    problem: text('problem', { enum: ['refused', 'rejected', 'unreachable'] }),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('money_cash_in_day').on(t.day)],
)
