// GitHub's tables, each named "github_..." (ADR-0012), following the data rules (ADR-0020).
// Class: general. The token is never here: it is the secret `github.token`.
// After a change, run `pnpm --filter @silas/plugin-github db:generate --name <what-changed>` and
// commit the new folder under migrations/. Never edit a migration that has been merged.
import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/** The portal's one settings row (id 1): which repositories it watches. */
export const settings = sqliteTable('github_settings', {
  id: integer('id').primaryKey(),
  /** A JSON list of "<account>/<name>"; empty watches the recently pushed ones. */
  repos: text('repos').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/** The id of the settings row and of the snapshot row. */
export const ONE_ROW = 1

/**
 * GitHub's last answer to each URL the last look asked for: its ETag and the part of its body
 * the portal reads, as JSON. A 304 reuses the body, and costs nothing of the hourly limit. Rows a
 * look didn't ask for go after it.
 */
export const etags = sqliteTable('github_etags', {
  /** The API path and query, with the cache's shape version in front. */
  url: text('url').primaryKey(),
  etag: text('etag').notNull(),
  body: text('body').notNull(),
  createdAt: text('created_at').notNull(),
  /** When GitHub last sent this body. */
  updatedAt: text('updated_at').notNull(),
})

/** The last look (id 1): the snapshot the body shows, and how the looks have gone lately. */
export const snapshot = sqliteTable('github_snapshot', {
  id: integer('id').primaryKey(),
  /** The contract's Snapshot without its settings, as JSON. */
  json: text('json').notNull(),
  /** When the last look started, whether it worked or not; null before the first. */
  lookedAt: text('looked_at'),
  /** Failed looks in a row; 0 after one that worked. */
  failures: integer('failures').notNull().default(0),
  /** Whether GitHub refused the token (401) on the last look. */
  refused: integer('refused', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const CHECKS = ['passing', 'failing', 'running', 'none'] as const

/**
 * Each pull request seen open or merged, so a named event goes out once: its checks as last seen
 * and when it merged. The days are the owner's (ctx.dayOf), for the daily line. A row not seen
 * open whose last change is older than 30 days goes.
 */
export const pulls = sqliteTable(
  'github_pulls',
  {
    /** "<account>/<name>". */
    repo: text('repo').notNull(),
    number: integer('number').notNull(),
    checks: text('checks', { enum: CHECKS }).notNull(),
    openedAt: text('opened_at').notNull(),
    openedDay: text('opened_day').notNull(),
    /** Null until it is seen merged. */
    mergedAt: text('merged_at'),
    mergedDay: text('merged_day'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.repo, t.number] }),
    index('github_pulls_opened_day').on(t.openedDay),
    index('github_pulls_merged_day').on(t.mergedDay),
  ],
)
