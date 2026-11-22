// To-do's tables, each named "todo_..." (ADR-0012), following the data rules (ADR-0020): one owner
// per home, UUIDv7 text ids for rows made over time, times as UTC ISO strings with the owner's day
// beside them where a row belongs to a day. After a change, run
// `pnpm --filter @silas/plugin-todo db:generate --name <what-changed>` and commit the new folder
// under migrations/. Never edit a migration that has been merged.
import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/** The owner's areas: a name and a colour key from AREA_COLORS. */
export const areas = sqliteTable('todo_areas', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  color: text('color').notNull(),
  sort: integer('sort').notNull(),
  /** The block length for its tasks that set none; null takes the owner's default. */
  minutes: integer('minutes'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const tasks = sqliteTable(
  'todo_tasks',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    /** Null: in no area ("Anywhere"). Cleared when its area is deleted. */
    areaId: text('area_id'),
    minutes: integer('minutes'),
    note: text('note').notNull().default(''),
    repeatDays: integer('repeat_days'),
    /** Resting until this owner day (YYYY-MM-DD). */
    notBefore: text('not_before'),
    /** 'open', 'done' or 'dropped' (taken off the list, kept for the history). */
    status: text('status').notNull(),
    /** The owner day of the last "Not now", and how many there were that day. */
    notNowOn: text('not_now_on'),
    notNowCount: integer('not_now_count').notNull().default(0),
    /** On how many different days it was put off. */
    skipDays: integer('skip_days').notNull().default(0),
    /** 1 once put off on three different days: on the Stuck shelf. */
    stuck: integer('stuck').notNull().default(0),
    /** 'widget', 'silas', 'telegram' or 'photo'. */
    source: text('source').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    doneAt: text('done_at'),
    /** When it was dropped; null unless its status is 'dropped'. */
    droppedAt: text('dropped_at'),
  },
  (t) => [index('todo_tasks_status').on(t.status)],
)

/** Every timed block, work or break. Kept after its task is deleted: it is what patterns read. */
export const sessions = sqliteTable(
  'todo_sessions',
  {
    id: text('id').primaryKey(),
    /** 'work' or 'break'. */
    kind: text('kind').notNull(),
    taskId: text('task_id'),
    areaId: text('area_id'),
    title: text('title').notNull(),
    /** The owner's day the block started on. */
    day: text('day').notNull(),
    startedAt: text('started_at').notNull(),
    plannedMinutes: integer('planned_minutes').notNull(),
    endsAt: text('ends_at').notNull(),
    endedAt: text('ended_at'),
    /** 'done', 'switched', 'stopped' or 'ranLong'; null while it runs. */
    outcome: text('outcome'),
    /** When the time's-up message went out. */
    timeUpAt: text('time_up_at'),
    /** When the overtime check-in went out. */
    overAt: text('over_at'),
    /**
     * 1 for a block with no set length: it counts up until it is stopped. While it runs, its
     * planned minutes and end are only the cap a forgotten one ends at; once ended, they are
     * what it actually took.
     */
    untimed: integer('untimed').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('todo_sessions_day').on(t.day)],
)

/** One row per owner day the rotation touched: today's lanes and the close-out. */
export const days = sqliteTable('todo_days', {
  day: text('day').primaryKey(),
  /** JSON array of area ids, or null when the rotation picks. */
  lanes: text('lanes'),
  closedAt: text('closed_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/** Notes about how the owner works, from the widget or Silas. */
export const notes = sqliteTable('todo_notes', {
  id: text('id').primaryKey(),
  text: text('text').notNull(),
  /** 'widget' or 'silas'. */
  source: text('source').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/** What Claude made of a photo: kept so a Telegram button can add its tasks later. Never the photo. */
export const suggestions = sqliteTable('todo_suggestions', {
  id: text('id').primaryKey(),
  /** 'widget' or 'telegram'. */
  source: text('source').notNull(),
  summary: text('summary').notNull(),
  /** JSON arrays, as PhotoAdvice has them. */
  tips: text('tips').notNull(),
  tasks: text('tasks').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  addedAt: text('added_at'),
})

/** The "what am I missing" read-outs, newest last. */
export const insights = sqliteTable('todo_insights', {
  id: text('id').primaryKey(),
  /** JSON: Insights without `at`. */
  body: text('body').notNull(),
  model: text('model').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/**
 * The shopping list: things to buy, never tasks (no timer, no area, no rotation). A line stays
 * when it is bought or taken off, so the Bought fold can put it back.
 */
export const shopping = sqliteTable(
  'todo_shopping',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    /** How many, 1 to 99. */
    quantity: integer('quantity').notNull().default(1),
    note: text('note').notNull().default(''),
    /** 'open', 'bought' or 'removed' (taken off without buying). */
    status: text('status').notNull(),
    /** 'widget', 'silas' or 'telegram'. */
    source: text('source').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    boughtAt: text('bought_at'),
  },
  (t) => [index('todo_shopping_status').on(t.status)],
)

/** The owner's timer settings: one row, id 1. Missing until the owner changes one. */
export const settings = sqliteTable('todo_settings', {
  id: integer('id').primaryKey(),
  blockMinutes: integer('block_minutes').notNull(),
  breakMinutes: integer('break_minutes').notNull(),
  chime: integer('chime').notNull(),
  /** Null: never offer to close out. */
  dayCap: integer('day_cap'),
  /** JSON array of { kind, until }. */
  muted: text('muted').notNull().default('[]'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})
