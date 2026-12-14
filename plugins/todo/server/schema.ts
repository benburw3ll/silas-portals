// To-do's tables, each named "todo_..." (ADR-0012), following the data rules (ADR-0020): one owner
// per home, UUIDv7 text ids for rows made over time, times as UTC ISO strings with the owner's day
// beside them where a row belongs to a day. A room's photo is a blob of To-do's (ctx.blobs) with a
// row in todo_room_photos (ADR-0057). After a change, run
// `pnpm --filter @silas/plugin-todo db:generate --name <what-changed>` and commit the new folder
// under migrations/. Never edit a migration that has been merged.
import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'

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
    /** The room it is in (todo_rooms); null for none. Cleared when its room is removed. */
    roomId: text('room_id'),
    minutes: integer('minutes'),
    note: text('note').notNull().default(''),
    repeatDays: integer('repeat_days'),
    /**
     * The weekdays a chore comes back on, "mon" to "sun" comma-joined in week order ("tue,fri");
     * null unless it repeats on weekdays. Never set beside repeat_days: setting one clears the other.
     */
    repeatOn: text('repeat_on'),
    /**
     * The id a repeating chore's copies share: a copy made on done keeps it. Null reads as the row's
     * own id (rows from before it, never backfilled).
     */
    choreId: text('chore_id'),
    /**
     * The owner day (YYYY-MM-DD) it is planned for; null is the Backlog (ADR-0055). An open task
     * whose day has passed is carried: read, never written.
     */
    day: text('day'),
    /** 'open', 'done' or 'dropped' (taken off the list, kept for the history). */
    status: text('status').notNull(),
    /** The owner day of the last "Not now": it goes last in today's order for the rest of it. */
    notNowOn: text('not_now_on'),
    /** 'widget', 'silas', 'telegram' or 'photo'. */
    source: text('source').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    doneAt: text('done_at'),
    /** When it was dropped; null unless its status is 'dropped'. */
    droppedAt: text('dropped_at'),
  },
  (t) => [
    index('todo_tasks_status').on(t.status),
    index('todo_tasks_day').on(t.day),
    index('todo_tasks_room').on(t.roomId),
  ],
)

/**
 * The rooms of the owner's home (ADR-0055, point 8), in the owner's order: set up once by the
 * owner's own list (todo.setRooms). Never a room's name in code, tests or logs.
 */
export const rooms = sqliteTable('todo_rooms', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  sort: integer('sort').notNull(),
  /**
   * When todo.quietRoom last started for it: once per quiet spell, so it may start again only
   * after a task was done in it since. Null while it never did.
   */
  cuedAt: text('cued_at'),
  /** When it was set up: a room's quiet days count from here until a task is done in it. */
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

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
    /**
     * When the owner paused it; null while it counts. Resuming moves the start and the end on by
     * the pause, so from one to the other is always the time actually worked.
     */
    pausedAt: text('paused_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('todo_sessions_day').on(t.day)],
)

/** One row per owner day the owner closed out ("Done for today"). */
export const days = sqliteTable('todo_days', {
  day: text('day').primaryKey(),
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

/**
 * A photo's list (ADR-0057): what Claude made of a photo, then the owner's changes, until its tasks
 * are added or it is put away. The photo itself is a row of todo_room_photos.
 */
export const suggestions = sqliteTable('todo_suggestions', {
  id: text('id').primaryKey(),
  /** 'widget' or 'telegram'. */
  source: text('source').notNull(),
  summary: text('summary').notNull(),
  /**
   * JSON arrays, as PhotoAdvice has them. A task stored before numbers were kept has no `n`: it
   * reads back numbered by its place in the list, from 1.
   */
  tips: text('tips').notNull(),
  tasks: text('tasks').notNull(),
  /** The kept photo it was made from (todo_room_photos); null once that photo is deleted. */
  photoId: text('photo_id'),
  /** The room its tasks go in when added; null while none is named. */
  roomId: text('room_id'),
  /** The number the next task added to it gets: a dropped number is never given again. */
  nextN: integer('next_n'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  addedAt: text('added_at'),
  /** When the owner put it away without adding it. */
  closedAt: text('closed_at'),
})

/**
 * A room's photo (ADR-0057): its bytes are a blob under To-do (ctx.blobs), the same bytes are one
 * row. Kept until the owner deletes it; a removed room's photos stay, in no room.
 */
export const roomPhotos = sqliteTable(
  'todo_room_photos',
  {
    /** A UUIDv7: the time first. */
    id: text('id').primaryKey(),
    blobId: text('blob_id').notNull().unique(),
    /** The room it is kept with (todo_rooms); null for none. */
    roomId: text('room_id'),
    /** The owner day it was kept on. */
    day: text('day').notNull(),
    mediaType: text('media_type').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    bytes: integer('bytes').notNull(),
    /** 'widget' or 'telegram'. */
    source: text('source').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('todo_room_photos_room').on(t.roomId)],
)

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

/**
 * The Daily list (#1473): the few things the owner does every day, never tasks (no day, area,
 * timer or rotation). Removing an item keeps its row (`removed_at`), so a light rule keyed on its
 * id and its old ticks still resolve.
 */
export const daily = sqliteTable('todo_daily', {
  /** A UUIDv7: a light rule's key (core's owner goals, #1475). */
  id: text('id').primaryKey(),
  /** 1 to 80 characters. */
  title: text('title').notNull(),
  /** Its place on the list, from 0. */
  sort: integer('sort').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  /** When it was taken off the list; null while it is on it. */
  removedAt: text('removed_at'),
})

/**
 * One row per Daily item ticked on a Daily day. A Daily day turns at 04:00 on the owner's clock
 * (DAILY_TURNS_AT), so a tick at 00:30 counts for the day before: `day` is that Daily day, never
 * ctx.dayOf(). Unticking deletes the row.
 */
export const dailyTicks = sqliteTable(
  'todo_daily_ticks',
  {
    itemId: text('item_id').notNull(),
    /** The Daily day (YYYY-MM-DD) the tick counts for: dailyDayAt(done_at). */
    day: text('day').notNull(),
    doneAt: text('done_at').notNull(),
    /** 'widget' (a press in the body), 'silas' or 'other' (a command, an automation). */
    source: text('source').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.day] }), index('todo_daily_ticks_day').on(t.day)],
)

/** The owner's timer settings: one row, id 1. Missing until the owner changes one. */
export const settings = sqliteTable('todo_settings', {
  id: integer('id').primaryKey(),
  blockMinutes: integer('block_minutes').notNull(),
  breakMinutes: integer('break_minutes').notNull(),
  chime: integer('chime').notNull(),
  /** Null: never offer to close out. */
  dayCap: integer('day_cap'),
  /** A room with nothing done in it for this many days is quiet. */
  roomQuietDays: integer('room_quiet_days').notNull().default(14),
  /** JSON array of { kind, until }. */
  muted: text('muted').notNull().default('[]'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})
