// GitHub's tables, each named "github_..." (ADR-0012), following the data rules (ADR-0020).
// Class: general. The token is never here: it is the secret `github.token`.
// After a change, run `pnpm --filter @silas/plugin-github db:generate --name <what-changed>` and
// commit the new folder under migrations/. Never edit a migration that has been merged.
import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/**
 * The portal's one settings row (id 1): which repositories it watches, and the words a board is
 * found by (null: the contract's default).
 */
export const settings = sqliteTable('github_settings', {
  id: integer('id').primaryKey(),
  /** A JSON list of "<account>/<name>"; empty watches the recently pushed ones. */
  repos: text('repos').notNull(),
  /** The label that marks a milestone card. */
  cardLabel: text('card_label'),
  /** The Project field whose options are the lanes. */
  laneField: text('lane_field'),
  /** The start of a Status option that waits on the owner; "" marks none. */
  waitingStatus: text('waiting_status'),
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
  /** When the boards were last read; null before the first read. Only the board read sets it. */
  boardsAt: text('boards_at'),
  /** Why the last read of the boards failed as a whole, or null. */
  boardsError: text('boards_error'),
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

// The boards (O38, ADR-0067), as the last board read found them on the owner's Projects. Every
// id a move sends to GitHub comes from these rows. Titles are GitHub's, cut to 200; a body is
// never kept (a card's is read for its marker and dropped).

/** One row per repository with a board, in the Projects' order. */
export const boards = sqliteTable('github_boards', {
  /** "<account>/<name>". */
  repo: text('repo').primaryKey(),
  /** Its place among the boards. */
  position: integer('position').notNull(),
  /** The Project its cards are on: its number, and its node id (a card's place is set by it). */
  project: integer('project').notNull(),
  projectNode: text('project_node').notNull(),
  /** The lane field's id on the Project; null when the Project has neither it nor Status. */
  laneField: integer('lane_field'),
  /** The contract's BoardLane list, in the field's order, as JSON. */
  lanes: text('lanes').notNull(),
  /** The repository's open milestones as JSON: number, code, title and due date. */
  milestones: text('milestones').notNull(),
  /** The numbers of its open issues whose Status waits on the owner, as JSON. */
  waiting: text('waiting').notNull(),
  waitsOnOwner: integer('waits_on_owner', { mode: 'boolean' }).notNull().default(false),
  /** Why the last read of this board failed, in plain words, or null. */
  error: text('error'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/**
 * Each milestone card on a board, in the Project's order: `position` counts across the whole
 * Project, so a card's place can be set relative to any other.
 */
export const boardCards = sqliteTable(
  'github_board_cards',
  {
    repo: text('repo').notNull(),
    /** The card's own issue number. */
    number: integer('number').notNull(),
    position: integer('position').notNull(),
    /** The Project item's id and node id: what a move names. */
    item: integer('item').notNull(),
    itemNode: text('item_node').notNull(),
    code: text('code'),
    title: text('title').notNull(),
    /** The milestone it stands for; null for the findings card. */
    milestone: integer('milestone'),
    /** The lane option's id; null without one. */
    lane: text('lane'),
    closed: integer('closed').notNull(),
    total: integer('total').notNull(),
    waitsOnOwner: integer('waits_on_owner', { mode: 'boolean' }).notNull().default(false),
    dueOn: text('due_on'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.repo, t.number] }),
    index('github_board_cards_order').on(t.repo, t.position),
  ],
)

/**
 * The issues under a card, as last read by `github.board` with that card's milestone: the issues
 * a move may name, with GitHub's REST ids (a place under a card is set by them) and their order.
 */
export const boardIssues = sqliteTable(
  'github_board_issues',
  {
    repo: text('repo').notNull(),
    number: integer('number').notNull(),
    /** The card it sits under, by the card's issue number. */
    card: integer('card').notNull(),
    issueId: integer('issue_id').notNull(),
    position: integer('position').notNull(),
    title: text('title').notNull(),
    open: integer('open', { mode: 'boolean' }).notNull(),
    openedAt: text('opened_at').notNull(),
    milestone: integer('milestone'),
    /**
     * Closed as not planned while still under its card (#1317): kept so the card's counts leave
     * it out, and never an issue a move or a delete names (issueRows skips it).
     */
    dropped: integer('dropped', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.repo, t.number] }),
    index('github_board_issues_order').on(t.repo, t.card, t.position),
  ],
)

/**
 * A short summary of each issue (#1308), written by AI only when the owner presses Summarize in
 * the board's issues panel: model text from the issue's title and body, kept as plain text on one
 * line. Never sent to GitHub, Telegram or Silas. A summary belongs to the issue as it was at
 * `issue_updated_at`, GitHub's stamp of its last change; a press writes it again once that moves.
 * A card's closed issues lose theirs at the next press, and a repository's go with its board.
 */
export const summaries = sqliteTable(
  'github_issue_summaries',
  {
    /** "<account>/<name>". */
    repo: text('repo').notNull(),
    number: integer('number').notNull(),
    summary: text('summary').notNull(),
    issueUpdatedAt: text('issue_updated_at').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.repo, t.number] })],
)

/** Who pressed: the owner in the body, Silas's tool, or anything else (always refused). */
export const DOORS = ['body', 'silas', 'other'] as const
/** The writes (ADR-0067 decision 2), and the deletes' four (ADR-0072 decision 1). */
export const WRITE_KINDS = [
  'card-lane',
  'card-place',
  'issue-milestone',
  'issue-place',
  'issue-close',
  'issue-unlink',
  'issue-drop',
  'milestone-delete',
] as const
export const OUTCOMES = ['done', 'refused', 'failed'] as const

/**
 * Every move's writes to GitHub and every refusal (ADR-0067 decision 5), kept 30 days: pruned on
 * each move. Numbers and words from fixed lists only: never a title.
 */
export const writes = sqliteTable(
  'github_writes',
  {
    /** A UUIDv7. */
    id: text('id').primaryKey(),
    at: text('at').notNull(),
    day: text('day').notNull(),
    door: text('door', { enum: DOORS }).notNull(),
    kind: text('kind', { enum: WRITE_KINDS }).notNull(),
    repo: text('repo').notNull(),
    /** The card's or the issue's number. */
    number: integer('number').notNull(),
    outcome: text('outcome', { enum: OUTCOMES }).notNull(),
    /** GitHub's HTTP status for a failed write; null otherwise. */
    status: integer('status'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('github_writes_at').on(t.at)],
)
