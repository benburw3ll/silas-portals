// To-do's public contract: what its widget, Silas and HTTP callers see. An ADHD-friendly list:
// colour-coded areas the owner names, every open task either on a day or in the Backlog
// (ADR-0055), a timer on any of them, a room's photo kept with its room and turned into a list
// worked out with Silas before anything is added (ADR-0057), which Silas can look at again
// (ADR-0098), and patterns from what was done. No server code here, so the widget imports it
// too. Names are public: renaming one later needs an alias.
import { AI_IMAGE_TYPES, defineAction, defineEvent, EventId, LookPhoto } from '@silas/sdk'
import { z } from 'zod'

// ---------------------------------------------------------------------------------------------
// Shapes

/**
 * The colours an area can take: names, so Silas can say "make Home jade". None of them is one of
 * the console's state colours (red overdue, amber waiting, gold the primary action, violet
 * selection), so an area's colour reads as identity, never alarm. The UI maps each to its hex.
 */
export const AREA_COLORS = [
  'rose',
  'clay',
  'olive',
  'sage',
  'jade',
  'teal',
  'blue',
  'indigo',
  'orchid',
  'berry',
  'slate',
  'sand',
] as const
export const AreaColor = z.enum(AREA_COLORS)
export type AreaColor = z.infer<typeof AreaColor>

export const MAX_AREAS = 24
export const MAX_TITLE_CHARS = 120
export const MAX_NOTE_CHARS = 1000
export const MAX_AREA_NAME_CHARS = 40
/** The longest block a timer runs. */
export const MAX_BLOCK_MINUTES = 240
/** The block when neither the task, its area nor the owner set one. */
export const DEFAULT_BLOCK_MINUTES = 15
export const DEFAULT_BREAK_MINUTES = 5
/** The starter block: "Just 5 min". */
export const STARTER_MINUTES = 5
/** Claude suggests this many steps at most when a task is shrunk. */
export const MAX_SUGGESTED_STEPS = 3
/** The owner may split a task into this many steps at most, after editing Claude's suggestion. */
export const MAX_SPLIT_STEPS = 8
/** An untimed block left running ends by itself after this long. */
export const UNTIMED_CAP_MINUTES = MAX_BLOCK_MINUTES
/** The category a new task goes in when none is named. */
export const DEFAULT_AREA_NAME = 'Other'
/** The block lengths the widget offers. */
export const BLOCK_PRESETS = [5, 10, 15, 25, 45] as const
/** The most days one read of todo.days answers: two weeks. */
export const MAX_DAYS_READ = 14
/** The soft cap on work blocks a day before the rotation offers to close the day out. */
export const DEFAULT_DAY_CAP = 8
/** The most rooms a home keeps. */
export const MAX_ROOMS = 40
export const MAX_ROOM_NAME_CHARS = 40
/** A room is quiet after this many days with nothing done in it, unless the owner set another. */
export const DEFAULT_ROOM_QUIET_DAYS = 14
/** How many days back a room's "done lately" counts. */
export const ROOM_DONE_DAYS = 30

export const Area = z.object({
  id: z.string(),
  name: z.string(),
  color: AreaColor,
  sort: z.int(),
  /** The block length for its tasks that set none; null takes the owner's default. */
  minutes: z.int().min(1).max(MAX_BLOCK_MINUTES).nullable(),
  open: z.int().min(0).describe('How many open tasks it holds.'),
})
export type Area = z.infer<typeof Area>

/**
 * A room of the owner's home (ADR-0055, point 8): where a task is, beside its category (the kind
 * of work, which carries the colour). Rooms are the owner's data, kept in the home and set up
 * once; no room's name is ever in code, tests or logs.
 */
export const Room = z.object({
  id: z.string(),
  name: z.string(),
  sort: z.int(),
  open: z.int().min(0).describe('How many open tasks are in it.'),
  /** Tasks done in it over the last ROOM_DONE_DAYS days. */
  doneLately: z.int().min(0),
  /** The owner day a task in it was last done; null when none ever was. */
  lastDoneDay: z.iso.date().nullable(),
  /** Whole days since the later of `lastDoneDay` and the day the room was set up. */
  quietDays: z.int().min(0),
  /** Nothing done in it for the owner's `roomQuietDays` or longer. Said plainly, never as a failure. */
  quiet: z.boolean(),
  /** How many photos of it are kept (ADR-0057). */
  photos: z.int().min(0),
  /** The owner day its newest photo was taken; null when it has none. */
  lastPhotoDay: z.iso.date().nullable(),
})
export type Room = z.infer<typeof Room>

/**
 * A photo of a room, kept in the data home with its room and date (ADR-0057). Never its bytes:
 * todo.roomPhoto answers those to the widget alone.
 */
export const RoomPhoto = z.object({
  id: z.string(),
  /** The room it is kept with; null for one in no room (none was named, or its room was removed). */
  roomId: z.string().nullable(),
  at: z.iso.datetime(),
  /** The owner day it was taken on. */
  day: z.iso.date(),
  width: z.int().min(1),
  height: z.int().min(1),
  /** One line on what it showed, from the list made of it; "" when none was made. */
  summary: z.string(),
})
export type RoomPhoto = z.infer<typeof RoomPhoto>

/** The weekdays a chore can repeat on, in week order: Monday first, as the week view has it. */
export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
export const Weekday = z.enum(WEEKDAYS)
export type Weekday = z.infer<typeof Weekday>
/** The weekdays a chore comes back on: one to all seven, each once. */
export const RepeatOn = z.array(Weekday).min(1).max(WEEKDAYS.length)

const WEEKDAY_WORDS: Record<Weekday, string> = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun',
}

/**
 * How a task repeats, in a few words: "every Tue", "every Mon, Thu", "every 3 days", or null for a
 * one-off. One wording for every place a repeat is put into words.
 */
export function repeatWords(t: {
  repeatDays: number | null
  repeatOn: readonly Weekday[] | null
}): string | null {
  if (t.repeatOn !== null) {
    if (t.repeatOn.length === WEEKDAYS.length) return 'every day'
    return `every ${t.repeatOn.map((d) => WEEKDAY_WORDS[d]).join(', ')}`
  }
  if (t.repeatDays === null) return null
  return t.repeatDays === 1 ? 'every day' : `every ${String(t.repeatDays)} days`
}

export const TASK_SOURCES = ['widget', 'silas', 'telegram', 'photo'] as const
/** `dropped`: taken off the list without doing it. It is kept, so the history shows what was let go. */
export const TASK_STATUSES = ['open', 'done', 'dropped'] as const

export const Task = z.object({
  id: z.string(),
  title: z.string(),
  areaId: z.string().nullable(),
  /** The room it is in; null for a task in no room. A removed room's tasks stay, in no room. */
  roomId: z.string().nullable(),
  /** The block length for this task; null takes the owner's default block. */
  minutes: z.int().min(1).max(MAX_BLOCK_MINUTES).nullable(),
  note: z.string(),
  /** A chore that comes back this many days after it is done; null for a one-off. */
  repeatDays: z.int().min(1).max(365).nullable(),
  /**
   * A chore that comes back on these weekdays, in week order; null unless it does. A task has
   * `repeatDays` or `repeatOn`, never both.
   */
  repeatOn: RepeatOn.nullable(),
  /**
   * The id a chore keeps across its copies: the next one made on done has the same. A one-off's is
   * its own id. todo.tasks lists tasks by it, and todo.taskDone carries it.
   */
  choreId: z.string(),
  /**
   * The owner day it is planned for; null is the Backlog. Every open task is in exactly one of
   * the two (ADR-0055). A done or dropped task keeps the day it had.
   */
  day: z.iso.date().nullable(),
  /**
   * Carried over: open, and planned for a day before today. It shows on today's list, muted,
   * until the owner keeps it (it moves to today), puts it in the Backlog, drops it or does it.
   */
  carried: z.boolean(),
  /** The timer length a press starts: its own minutes, else its area's, else the owner's default. */
  blockMinutes: z.int().min(1).max(MAX_BLOCK_MINUTES),
  status: z.enum(TASK_STATUSES),
  /** "Not now" today: it goes last in today's order for the rest of the day, and nothing else. */
  notNowToday: z.boolean(),
  source: z.enum(TASK_SOURCES),
  createdAt: z.iso.datetime(),
  doneAt: z.iso.datetime().nullable(),
  /** When it was dropped; null unless its status is `dropped`. */
  droppedAt: z.iso.datetime().nullable(),
})
export type Task = z.infer<typeof Task>

export const SESSION_KINDS = ['work', 'break'] as const
/**
 * How a block ended: the task was done, the owner moved on to the next, just stopped, or it ran
 * long (twice the plan, an hour over at most) and core closed it. None of them is a failure.
 */
export const SESSION_OUTCOMES = ['done', 'switched', 'stopped', 'ranLong'] as const
export type SessionOutcome = (typeof SESSION_OUTCOMES)[number]

/** One timed block: work on a task, or a break. Every block is kept: it is what patterns read. */
export const Session = z.object({
  id: z.string(),
  kind: z.enum(SESSION_KINDS),
  taskId: z.string().nullable(),
  areaId: z.string().nullable(),
  /** The task's title when the block started ("Break" for a break). */
  title: z.string(),
  /** When it began, moved on by the length of every pause since resumed. */
  startedAt: z.iso.datetime(),
  plannedMinutes: z.int().min(1),
  /** When the timer runs out: the start plus the planned minutes plus any extensions. */
  endsAt: z.iso.datetime(),
  endedAt: z.iso.datetime().nullable(),
  outcome: z.enum(SESSION_OUTCOMES).nullable(),
  /** When the time's-up message went out; null while the timer still runs. */
  timeUpAt: z.iso.datetime().nullable(),
  /**
   * No set length: it counts up from startedAt until it is stopped, with no time's-up message.
   * While it runs, endsAt is only the cap a forgotten one ends at.
   */
  untimed: z.boolean(),
  /** When it was paused: the clock stands there until it is resumed. Null while it counts. */
  pausedAt: z.iso.datetime().nullable(),
})
export type Session = z.infer<typeof Session>

export const Settings = z.object({
  blockMinutes: z.int().min(1).max(MAX_BLOCK_MINUTES),
  breakMinutes: z.int().min(1).max(60),
  /** A soft chime in the widget when a timer runs out. */
  chime: z.boolean(),
  /** After this many work blocks in a day the rotation offers to close the day out; null for never. */
  dayCap: z.int().min(1).max(48).nullable(),
  /** A room with nothing done in it for this many days is quiet. */
  roomQuietDays: z.int().min(1).max(365),
  /** Finding kinds the owner said were not useful, each muted until its day. */
  muted: z.array(z.object({ kind: z.string(), until: z.iso.date() })),
})
export type Settings = z.infer<typeof Settings>

/** A block on today's trail: one coloured dot per block, in order. */
export const TrailBlock = z.object({
  id: z.string(),
  kind: z.enum(SESSION_KINDS),
  areaId: z.string().nullable(),
  minutes: z.int().min(0),
  outcome: z.enum(SESSION_OUTCOMES).nullable(),
})

/** What the timed blocks say (server/patterns.ts): the board shows the first of them. */
export const PATTERN_KINDS = [
  /** Blocks in an area run well over (or under) plan: `value` is the block worth planning. */
  'drift',
  /** A one-off done again and again at a steady gap: `value` is the repeat worth setting, in days. */
  'repeats',
  /** An area with open tasks and no block for a while: `value` is the days since. */
  'quiet',
  /** Lots of very short blocks today: `value` is the block worth trying tomorrow. */
  'choppy',
  /** The hours most finished blocks land in: `value` is the first hour of the band. */
  'bestHours',
] as const

/** What the list itself says (server/review.ts): how it is organised, and where the doing goes. */
export const REVIEW_KINDS = [
  /** A task added and let go again and again: `value` is how many times it was dropped. */
  'comesBack',
  /** A category with tasks waiting for weeks and none done lately: `value` is its open tasks. */
  'waiting',
  /** A category with too many open tasks to scan: `value` is how many. */
  'split',
  /** Open tasks in no category, or left in "Other": `value` is how many. */
  'loose',
  /** Categories that hold a single task: `value` is how many such categories. */
  'merge',
  /** The category whose tasks were dropped most lately: `value` is how many. */
  'mostDropped',
  /** The category with the most tasks done lately: `value` is how many. */
  'mostDone',
] as const

export const FINDING_KINDS = [...PATTERN_KINDS, ...REVIEW_KINDS] as const
export type FindingKind = (typeof FINDING_KINDS)[number]

export const Finding = z.object({
  kind: z.enum(FINDING_KINDS),
  /** One line, plain and kind: never a telling-off, never a count of what was missed. */
  text: z.string(),
  areaId: z.string().nullable(),
  taskId: z.string().nullable(),
  /** The number the finding suggests (see FINDING_KINDS), or null. */
  value: z.int().nullable(),
})
export type Finding = z.infer<typeof Finding>

/** The most items the Daily list holds (#1473). */
export const MAX_DAILY_ITEMS = 30
/** The longest Daily item title: as long as a light rule's goal title in core. */
export const MAX_DAILY_TITLE_CHARS = 80
/**
 * The local time a Daily day turns (#1473): a tick at 00:30 counts for the day before. The nudge
 * `todo.daily` turns its day at the same time (its `dayTurnsAt`), so both sides agree.
 */
export const DAILY_TURNS_AT = '04:00'

/** A Daily item on its Daily day. */
export const DailyItem = z.object({
  id: z.string(),
  title: z.string(),
  /** Ticked on this Daily day. */
  done: z.boolean(),
  /** When it was ticked; null while it is not. */
  doneAt: z.iso.datetime().nullable(),
})
export type DailyItem = z.infer<typeof DailyItem>

/** The Daily list on today's Daily day (todo.daily). */
export const Daily = z.object({
  /** The Daily day, YYYY-MM-DD: before 04:00 on the owner's clock, the day before. */
  day: z.iso.date(),
  items: z.array(DailyItem).max(MAX_DAILY_ITEMS),
  done: z.int().min(0),
  total: z.int().min(0),
})
export type Daily = z.infer<typeof Daily>

/** The Daily list as the board carries it (#1473): the body's section and the card read it. */
export const BoardDaily = z.object({
  day: z.iso.date(),
  items: z
    .array(z.object({ id: z.string(), title: z.string(), done: z.boolean() }))
    .max(MAX_DAILY_ITEMS),
})
export type BoardDaily = z.infer<typeof BoardDaily>

export const Board = z.object({
  at: z.iso.datetime(),
  day: z.iso.date(),
  areas: z.array(Area),
  /**
   * Every open task (on any day, and the Backlog's) and the ones done today. Today's list is the
   * open ones whose day is today or before (the earlier ones are `carried`) plus the done ones;
   * the Backlog is the open ones with no day.
   */
  tasks: z.array(Task),
  /** The owner's rooms, in their order; empty until the owner sets them up. */
  rooms: z.array(Room),
  running: Session.nullable(),
  /** What to do next from today's list, best first, rotating across areas: task ids, at most three. */
  next: z.array(z.string()).max(3),
  today: z.object({
    blocks: z.array(TrailBlock),
    done: z.int().min(0),
    focusMinutes: z.int().min(0),
    /** The owner said "Done for today". Starting another block opens the day again. */
    closed: z.boolean(),
    /** Work blocks reached the day cap: offer to close out. */
    full: z.boolean(),
  }),
  /** The one finding worth showing now, if any (the body shows one at a time). */
  finding: Finding.nullable(),
  /**
   * The console card's four numbers (the mini widget): the Backlog, what was done from it this
   * week, today's done of planned, and how long the oldest Backlog task has waited.
   */
  counts: z.object({
    /** Open tasks in the Backlog (no day). */
    backlog: z.int().min(0),
    /** Tasks done since the start of the owner's week that were in the Backlog when done. */
    backlogDoneWeek: z.int().min(0),
    /** Tasks done today. */
    todayDone: z.int().min(0),
    /** Today's list: done today, plus open on today or carried from an earlier day. */
    todayPlanned: z.int().min(0),
    /** Whole days since the oldest open Backlog task was added; null with an empty Backlog. */
    oldestBacklogDays: z.int().min(0).nullable(),
  }),
  settings: Settings,
  /**
   * The Daily list on today's Daily day (#1473), active items in their order: never in `tasks`,
   * `next`, `today` or `counts`. Every board the server sends has it; a board built without it
   * (an older test's) reads an empty list.
   */
  daily: BoardDaily.default({ day: '1970-01-01', items: [] }),
})
export type Board = z.infer<typeof Board>

export const Note = z.object({
  id: z.string(),
  text: z.string(),
  source: z.enum(['widget', 'silas']),
  createdAt: z.iso.datetime(),
})
export type Note = z.infer<typeof Note>

export const AreaStats = z.object({
  areaId: z.string().nullable(),
  blocks: z.int().min(0),
  minutes: z.int().min(0),
  done: z.int().min(0),
  plannedMinutes: z.int().min(0),
  lastWorked: z.iso.date().nullable(),
})

export const Patterns = z.object({
  days: z.int(),
  from: z.iso.date(),
  to: z.iso.date(),
  totals: z.object({ blocks: z.int(), minutes: z.int(), done: z.int() }),
  byArea: z.array(AreaStats),
  /** Work blocks started in each hour of the owner's day, 0 to 23. */
  byHour: z.array(z.int().min(0)).length(24),
  findings: z.array(Finding),
  notes: z.array(Note),
})
export type Patterns = z.infer<typeof Patterns>

/** One day of the plan. */
export const DayList = z.object({
  day: z.iso.date(),
  /**
   * The day's tasks, open first. A day to come: the open tasks planned for it. Today: those,
   * the carried ones, and the ones done today. A past day: the ones done on it (its unchecked
   * tasks show on today, carried, and nowhere else).
   */
  tasks: z.array(Task),
})
export type DayList = z.infer<typeof DayList>

export const Days = z.object({
  today: z.iso.date(),
  days: z.array(DayList).min(1).max(MAX_DAYS_READ),
  /** The Backlog: open tasks on no day, oldest first. */
  backlog: z.array(Task),
})
export type Days = z.infer<typeof Days>

/** One category's counts over all time; `areaId` null is the tasks in no category. */
export const AreaTally = z.object({
  areaId: z.string().nullable(),
  open: z.int().min(0),
  done: z.int().min(0),
  dropped: z.int().min(0),
})

/** A past task, with the minutes its timers ran. */
export const PastTask = Task.extend({
  /** The minutes of every timer that ran on it; 0 when it was never timed. */
  spentMinutes: z.int().min(0),
})
export type PastTask = z.infer<typeof PastTask>

/** The most past tasks the history answers at once. */
export const MAX_HISTORY = 200

/** What was done and what was dropped: the numbers, and the past tasks themselves. */
export const History = z.object({
  at: z.iso.datetime(),
  day: z.iso.date(),
  totals: z.object({
    open: z.int().min(0),
    doneToday: z.int().min(0),
    /** Done in the last seven owner days, today included. */
    doneWeek: z.int().min(0),
    doneAll: z.int().min(0),
    droppedAll: z.int().min(0),
  }),
  /** Every category with a task, most done first. */
  byArea: z.array(AreaTally),
  /** Past tasks, done and dropped, newest first, each with the minutes its timers ran. */
  tasks: z.array(PastTask),
})
export type History = z.infer<typeof History>

/** One category in the list review; `areaId` null is the tasks in no category. */
export const AreaReview = z.object({
  areaId: z.string().nullable(),
  name: z.string(),
  open: z.int().min(0),
  /** Done in the last `doneDays` owner days. */
  done: z.int().min(0),
  /** Dropped in the last `droppedDays` owner days. */
  dropped: z.int().min(0),
})

/** A look over the list: what stands out about how it is organised and where the doing goes. */
export const Review = z.object({
  at: z.iso.datetime(),
  day: z.iso.date(),
  /** How many days back "done lately" counts. */
  doneDays: z.int(),
  /** How many days back "dropped lately" counts. */
  droppedDays: z.int(),
  /** The findings, most useful first, one of each kind at most (REVIEW_KINDS). */
  findings: z.array(Finding),
  /** Every category with a task open or lately done or dropped, most done first. */
  byArea: z.array(AreaReview),
})
export type Review = z.infer<typeof Review>

export const Insights = z.object({
  at: z.iso.datetime(),
  /** Things that look forgotten or left out. */
  missing: z.array(z.string()),
  /** Ways to do the same things in less time. */
  timeSavers: z.array(z.string()),
  /** One or two small experiments for the coming days. */
  tryNext: z.array(z.string()),
})
export type Insights = z.infer<typeof Insights>

/**
 * The most tasks one reading of a photo gives (#1512): a photo's list comes five at a time, and
 * "Ready for next 5?" reads the kept photo again for the five after them.
 */
export const MAX_PHOTO_TASKS = 5
/** The most tasks a photo's list holds while it is worked out: Claude's five and the owner's own. */
export const MAX_SUGGESTED_TASKS = 16
/** A photo's list stays open to work on this long after its last change. */
export const SUGGESTION_OPEN_HOURS = 24
/** The most room photos one read answers. */
export const MAX_ROOM_PHOTOS_READ = 50

export const SuggestedTask = z.object({
  /**
   * Its number in the list, kept for the list's whole life (as ADR-0050 keeps a plan's): a number
   * taken out is never given to another task, so "the second one" means the same two turns later.
   */
  n: z.int().min(1),
  title: z.string().min(1).max(MAX_TITLE_CHARS),
  minutes: z.int().min(1).max(MAX_BLOCK_MINUTES).nullable(),
  areaId: z.string().nullable(),
})
export type SuggestedTask = z.infer<typeof SuggestedTask>

/**
 * A photo's list (ADR-0057): what Claude made of a photo, then whatever the owner changed by
 * talking or in the widget. Nothing in it is on the to-do list until the owner adds it.
 */
export const PhotoAdvice = z.object({
  id: z.string(),
  at: z.iso.datetime(),
  /** One line on what the photo shows. */
  summary: z.string(),
  /** At most three, each short: where to start, or one change that makes next time easier. */
  tips: z.array(z.string()).max(3),
  /** Claude gives up to five, easiest win first; the owner's changes may leave none or more. */
  tasks: z.array(SuggestedTask).max(MAX_SUGGESTED_TASKS),
  /** The kept photo it was made from; null when the owner removed it, or for a list from before photos were kept. */
  photoId: z.string().nullable(),
  /** The room the photo and the tasks belong to; null while none is named. */
  roomId: z.string().nullable(),
  roomName: z.string().nullable(),
  /** When its tasks were added to the list; null while it is still being worked out. */
  addedAt: z.iso.datetime().nullable(),
})
export type PhotoAdvice = z.infer<typeof PhotoAdvice>

/** The most of one thing a shopping line holds. */
export const MAX_SHOP_QUANTITY = 99
/** The most lines one add takes. */
export const MAX_SHOP_ADD = 30
/** How many bought lines the list answers, newest first. */
export const SHOP_BOUGHT_SHOWN = 20
/** `removed`: taken off without buying it. It is kept, but nothing shows it. */
export const SHOP_STATUSES = ['open', 'bought', 'removed'] as const

/** One line of the shopping list: a thing to buy, never a task. */
export const ShopItem = z.object({
  id: z.string(),
  name: z.string(),
  quantity: z.int().min(1).max(MAX_SHOP_QUANTITY),
  note: z.string(),
  status: z.enum(SHOP_STATUSES),
  createdAt: z.iso.datetime(),
  boughtAt: z.iso.datetime().nullable(),
})
export type ShopItem = z.infer<typeof ShopItem>

export const Shopping = z.object({
  /** The open lines, oldest first. */
  items: z.array(ShopItem),
  /** The last SHOP_BOUGHT_SHOWN bought, newest first. */
  bought: z.array(ShopItem),
})
export type Shopping = z.infer<typeof Shopping>

/** How many lines are still to buy after a tick or a removal (#1065), so Silas never guesses. */
export const ShopLeft = z.int().min(0).describe('How many lines are still to buy after the change.')

/** Money as whole minor units (cents) and its currency code, as the Deals portal answers it. */
export const ShopMoney = z.object({
  minor: z.int().describe('The amount in minor units, such as cents.'),
  currency: z.string().length(3).describe('The ISO currency code, such as USD.'),
})
export type ShopMoney = z.infer<typeof ShopMoney>

/** Where a price comes from: a Deals hunt, or what the owner last paid. Amazon is no source (ADR-0091). */
export const SHOP_PRICE_SOURCES = ['hunt', 'purchase'] as const

/** A line's cheapest price, read from the Deals portal at the time: To-do keeps no prices. */
export const ShopPrice = z.object({
  store: z.string(),
  landed: ShopMoney.describe('What one costs in the end.'),
  url: z.url().nullable().describe("The product's page, a link the owner opens."),
  source: z.enum(SHOP_PRICE_SOURCES),
  seenAt: z.iso.datetime(),
})
export type ShopPrice = z.infer<typeof ShopPrice>

export const ShopPriceLine = z.object({
  id: z.string(),
  name: z.string(),
  quantity: z.int().min(1).max(MAX_SHOP_QUANTITY),
  cheapest: ShopPrice.nullable(),
  /** The cheapest was seen in the last 7 days. */
  fresh: z.boolean(),
  /** A look-up for it is queued or running. */
  looking: z.boolean(),
})
export type ShopPriceLine = z.infer<typeof ShopPriceLine>

/** A store cheapest for at least one line, with how many and what they cost there. */
export const ShopStore = z.object({
  store: z.string(),
  count: z.int().min(0),
  totals: z.array(ShopMoney),
})
export type ShopStore = z.infer<typeof ShopStore>

export const ShopPrices = z.object({
  /** False when the Deals portal is off or refuses: the list works, with no prices. */
  available: z.boolean(),
  /** The open lines, oldest first. */
  lines: z.array(ShopPriceLine),
  /** The stores cheapest for something, cheapest total first. */
  stores: z.array(ShopStore),
  /** About how many quick look-ups fit in today's AI budget. */
  lookUpsLeft: z.int().min(0),
})
export type ShopPrices = z.infer<typeof ShopPrices>

// ---------------------------------------------------------------------------------------------
// Inputs Silas fills

const areaRef = z
  .string()
  .min(1)
  .max(MAX_AREA_NAME_CHARS)
  .describe(
    'The area (the owner calls it a category), by its name (such as "Home") or id. A name that is not an area yet makes a new one with a free colour.',
  )
const roomRef = z
  .string()
  .min(1)
  .max(MAX_ROOM_NAME_CHARS)
  .describe(
    'A room of the home, by its name or id, from todo_rooms. Only a room the owner set up: a name that is not one is refused, never made.',
  )
const taskRoom = roomRef
  .nullable()
  .describe(
    'The room it is in, by its name or id, from todo_rooms; null takes it out of its room. Only pass one the owner named or the task plainly names.',
  )
const minutes = z
  .int()
  .min(1)
  .max(MAX_BLOCK_MINUTES)
  .describe('The block length in minutes, such as 15.')
const taskId = z.string().min(1).max(64).describe('The task id, from todo_board or todo_days.')
const planDay = z.iso
  .date()
  .nullable()
  .describe(
    'The owner day it is planned for, as YYYY-MM-DD (work it out from today in todo_days or todo_board); null puts it in the Backlog.',
  )

// ---------------------------------------------------------------------------------------------
// Reads
//
// `everyday: true` marks the 20 tools a To-do turn loads in full (ADR-0085): what an ordinary day
// asks for. Every other tool is sent deferred and found by search; `pnpm check` refuses more than
// PORTAL_LOADED_TOOLS marks.

export const board = defineAction({
  name: 'todo.board',
  everyday: true,
  label: 'Show the list',
  description:
    "The owner's whole to-do list: areas with their colours, every open task with the day it is planned for (day null is the Backlog; carried true is one left unchecked from an earlier day), the tasks done today, the running timer, what to do next, today's blocks and the Daily list (daily: the things done every day, each with done for today's Daily day; never tasks). Call it when the owner asks about their whole list or what they did today; for one day or the week, call todo_days.",
  input: z.object({}),
  output: Board,
})

export const next = defineAction({
  name: 'todo.next',
  everyday: true,
  label: "What's next",
  description:
    "What the owner is on now (the running timer, if any) and the next one to three tasks from today's list, rotating across areas. Call it when the owner asks what to do next. An empty list means nothing is left on today: the Backlog (todo_days) may still hold tasks.",
  input: z.object({}),
  output: z.object({ running: Session.nullable(), next: z.array(Task).max(3) }),
})

export const days = defineAction({
  name: 'todo.days',
  everyday: true,
  label: 'Show a day or the week',
  description:
    'What is on a day, or on several days in a row, and the Backlog (the tasks the owner put off, on no day). Call it when the owner asks "what is on today?", "what is on Thursday?", "what does my week look like?" or "what is in my backlog?". With no input it answers today. Each task has blockMinutes, the length its timer starts with. On today, carried true marks a task left unchecked from an earlier day: say so plainly, never as a failure.',
  input: z.object({
    from: z.iso.date().optional().describe('The first day, as YYYY-MM-DD; today when not given.'),
    days: z
      .int()
      .min(1)
      .max(MAX_DAYS_READ)
      .default(1)
      .describe('How many days in a row, such as 7 for a week.'),
  }),
  output: Days,
})

export const areas = defineAction({
  name: 'todo.areas',
  everyday: true,
  label: 'List the areas',
  description:
    "The owner's to-do areas (such as Home or Work) with their colours and how many open tasks each holds.",
  input: z.object({}),
  output: z.array(Area),
})

export const patterns = defineAction({
  name: 'todo.patterns',
  label: 'Show patterns',
  description:
    'Patterns in what the owner did on their to-do list: time per area, blocks that ran over, best hours, neglected areas, tasks passed over again and again, chores past their usual interval, and the notes kept about how the owner works. Call it when the owner asks what they are missing, how they are doing, or how to save time; then answer from it.',
  input: z.object({
    days: z.int().min(7).max(90).default(28).describe('How many days back to look.'),
  }),
  output: Patterns,
})

export const history = defineAction({
  name: 'todo.history',
  label: 'Show past tasks',
  description:
    "The owner's past tasks: what was done and what was dropped, newest first, each with when it was done (doneAt) and the minutes its timers ran (spentMinutes), with the counts done today, in the last seven days and over all time, and the counts per area. Call it when the owner asks what they got done, how long something took, which tasks they dropped, or how many they finished. To look the list over, call todo_review instead.",
  input: z.object({
    limit: z
      .int()
      .min(1)
      .max(MAX_HISTORY)
      .default(50)
      .describe('How many past tasks to answer, newest first.'),
    status: z
      .enum(['done', 'dropped'])
      .optional()
      .describe('Only the done, or only the dropped, tasks; both when not given.'),
  }),
  output: History,
})

export const review = defineAction({
  name: 'todo.review',
  label: 'Look over the list',
  description:
    "A look over the owner's whole to-do list, worked out from what is open, done and dropped: the category that gets the most done, the one whose tasks are let go most, a category with tasks waiting and nothing finished lately, a task added and let go again and again, a category too big to scan or holding a single task, and tasks with no category. Each finding is one ready line; byArea has the counts per category. Call it when the owner asks you to look over, review or critique their list, how to organise or tidy it, or what they do most or keep dropping. Answer with the two or three findings that matter most, briefly and kindly: never all of them, and never a telling-off. An empty findings list means nothing stands out.",
  input: z.object({}),
  output: Review,
})

export const notes = defineAction({
  name: 'todo.notes',
  label: 'Show the notes',
  description:
    'The notes kept about how the owner works best (such as "admin goes better before noon"). Patterns returns them too.',
  input: z.object({}),
  output: z.array(Note),
})

export const insights = defineAction({
  name: 'todo.insights',
  label: 'Last insights',
  description:
    'The last "what am I missing" read-out the owner asked for in the widget: things missed, time savers and things to try. Null when there is none yet. The widget only.',
  input: z.object({}),
  output: Insights.nullable(),
  tool: false,
})

// ---------------------------------------------------------------------------------------------
// What an automation may ask about now (ADR-0088, #1416): reads from To-do's own table, no AI.

/** The most open tasks todo.tasks offers as choices. */
export const MAX_TASK_CHOICES = 200

/** The open tasks as choices, for an automation's task setting. */
export const taskChoices = defineAction({
  name: 'todo.tasks',
  label: 'List the tasks',
  description:
    "The owner's open tasks as choices, for an automation's task setting: one per task, by its chore id (the id every copy of a repeating chore keeps, so a weekly one stays the same choice), repeating chores first, then by the day each is planned for, the Backlog last.",
  input: z.object({}),
  output: z.object({
    // An id in an automation's choice pattern: a chore id is a task's UUID.
    choices: z.array(z.object({ id: EventId, label: z.string() })).max(MAX_TASK_CHOICES),
  }),
  tool: false,
})

/** One task, now: for a rule such as "hold the light until the weekly task is done". */
export const taskDue = defineAction({
  name: 'todo.taskDue',
  label: 'A task today',
  description:
    "Whether one task (by its chore id, from todo.tasks) is due today, for an automation's check. known: the task is on the list (on a day, carried or in the Backlog) or a copy of it was done today. due: an open copy is planned for today or an earlier day (carried). doneToday: a copy was done today. A task it doesn't know answers all three false, never an error. What ends it: the event todo.taskDone whose choreId is the task's.",
  input: z.object({
    task: z.string().min(1).max(64).describe('The task, by its chore id from todo.tasks.'),
  }),
  output: z.object({ known: z.boolean(), due: z.boolean(), doneToday: z.boolean() }),
  tool: false,
  check: true,
})

/** Today's list in numbers, for an automation's check. */
export const todayCounts = defineAction({
  name: 'todo.today',
  label: "Today's list",
  description:
    "How today's list stands, for an automation's check: open is the open tasks on today's list (planned for today or carried from an earlier day), carried the open ones planned for an earlier day, and done the tasks done today.",
  input: z.object({}),
  output: z.object({ open: z.int().min(0), done: z.int().min(0), carried: z.int().min(0) }),
  tool: false,
  check: true,
})

// ---------------------------------------------------------------------------------------------
// Tasks

export const add = defineAction({
  name: 'todo.add',
  everyday: true,
  label: 'Add a task',
  description:
    'Adds one task to the to-do list, in an area (the owner calls it a category), with an optional timer length, note, repeat and day. It goes on today unless a day is given; day null puts it in the Backlog; a chore that repeats on weekdays (repeatOn, "every Tuesday") goes on the first of them from today, today included. Returns the task. When an open task already has that title, nothing is added: that task comes back with already true, so tell the owner it is already on the list. Use it when the owner says to add or remember to do something. Pass the area the owner names. When they name none, read todo_areas and pass the one the task plainly belongs in ("water the tomatoes" is Garden); only when none plainly fits, leave it out and the task goes in "Other". Never ask which. When the owner says they are starting on something now, call todo_start instead.',
  input: z.object({
    title: z.string().min(1).max(MAX_TITLE_CHARS).describe('What to do, in a few words.'),
    area: areaRef.optional(),
    room: taskRoom.optional(),
    minutes: minutes.optional(),
    note: z
      .string()
      .max(MAX_NOTE_CHARS)
      .optional()
      .describe('Anything else worth keeping with it.'),
    repeatDays: z
      .int()
      .min(1)
      .max(365)
      .optional()
      .describe(
        'For a chore that comes back a number of days after it is done, such as 3. Not with repeatOn.',
      ),
    repeatOn: RepeatOn.optional().describe(
      'For a chore that comes back on set weekdays, such as ["tue"] for every Tuesday or ["mon", "thu"]. Not with repeatDays.',
    ),
    day: planDay.optional(),
  }),
  output: Task.extend({
    already: z
      .boolean()
      .describe(
        'True when an open task already had this title: it is returned, nothing was added.',
      ),
  }),
  mutates: true,
})

export const addMany = defineAction({
  name: 'todo.addMany',
  everyday: true,
  label: 'Add tasks',
  description:
    'Adds several tasks at once, such as a list the owner dictates or the ones picked from a photo, on today unless a day is given (null is the Backlog). A title that an open task already has is not added again. Returns the tasks added, and in already the open tasks that were on the list before.',
  input: z.object({
    tasks: z
      .array(
        z.object({
          title: z.string().min(1).max(MAX_TITLE_CHARS),
          area: areaRef.optional(),
          minutes: minutes.optional(),
        }),
      )
      .min(1)
      .max(20)
      .describe('The tasks, each a title with an optional area and block length.'),
    day: planDay.optional(),
    room: taskRoom.optional().describe('The room every one of them is in, by its name or id.'),
    suggestion: z
      .string()
      .max(64)
      .optional()
      .describe('Set only by the widget and Telegram buttons; leave it out.'),
  }),
  output: z.object({ added: z.array(Task), already: z.array(Task) }),
  mutates: true,
})

export const update = defineAction({
  name: 'todo.update',
  everyday: true,
  label: 'Change a task',
  description:
    "Changes a task's title, area, block length, note, repeat or day. Returns the task. Find the id with todo_board or todo_days first. To only move it to a day or the Backlog, todo_plan is enough.",
  input: z.object({
    id: taskId,
    title: z.string().min(1).max(MAX_TITLE_CHARS).optional().describe('The new title.'),
    area: z
      .string()
      .max(MAX_AREA_NAME_CHARS)
      .optional()
      .describe('The new area by name or id; an empty string takes it out of any area.'),
    minutes: minutes
      .nullable()
      .optional()
      .describe("The new block length; null takes the area's or the owner's default."),
    note: z.string().max(MAX_NOTE_CHARS).optional().describe('The new note.'),
    repeatDays: z
      .int()
      .min(1)
      .max(365)
      .nullable()
      .optional()
      .describe(
        'Every how many days it comes back; null makes it a one-off. Setting it clears repeatOn.',
      ),
    repeatOn: RepeatOn.nullable()
      .optional()
      .describe(
        'The weekdays it comes back on, such as ["tue"]; null stops the weekday repeat. Setting it clears repeatDays; not with a repeatDays number.',
      ),
    day: planDay.optional(),
    room: taskRoom.optional(),
  }),
  output: Task,
  mutates: true,
})

export const done = defineAction({
  name: 'todo.done',
  everyday: true,
  label: 'Mark done',
  description:
    "Marks a task done, by id or by its title (and ends its timer if one runs). A repeating chore comes back after its interval, or on the next of its weekdays. Returns the task and, for a repeat, its next one. An item of the Daily list (todo_board's daily) is not a task: tick it with todo_dailyTick, never this.",
  input: z.object({
    id: taskId.optional(),
    title: z
      .string()
      .min(1)
      .max(MAX_TITLE_CHARS)
      .optional()
      .describe('The open task to mark done, by its title, when there is no id.'),
  }),
  output: z.object({ task: Task, repeat: Task.nullable() }),
  mutates: true,
})

export const reopen = defineAction({
  name: 'todo.reopen',
  everyday: true,
  label: 'Put it back',
  description: 'Puts a task that was marked done, or dropped, back on the list, open.',
  input: z.object({ id: taskId }),
  output: Task,
  mutates: true,
})

export const plan = defineAction({
  name: 'todo.plan',
  everyday: true,
  // The old "Not today" (a task resting until a day) is the same move: it is planned for that day.
  aliases: ['todo.snooze'],
  label: 'Move to a day',
  description:
    'Moves an open task to a day, or to the Backlog (day null), with no penalty: "do the gutters on Saturday", "not today", "put that in my backlog", "take it out of the backlog" (give it today). Tomorrow when no day is given. Returns the task.',
  input: z.object({
    id: taskId,
    day: planDay.optional(),
  }),
  output: Task,
  mutates: true,
})

export const SETTLE_CHOICES = ['keep', 'backlog'] as const

export const settle = defineAction({
  name: 'todo.settle',
  everyday: true,
  label: 'Settle carried tasks',
  description:
    'Settles the tasks carried over from earlier days in one step: keep moves them to today, backlog puts them in the Backlog. Every carried task when no ids are given. Use it only when the owner says what to do with them ("keep them all", "backlog the rest"); to cancel one, call todo_remove on it. Returns how many were settled.',
  input: z.object({
    choice: z.enum(SETTLE_CHOICES).describe('keep: on today. backlog: in the Backlog.'),
    ids: z
      .array(taskId)
      .min(1)
      .max(100)
      .optional()
      .describe('Only these carried tasks; every carried task when not given.'),
  }),
  output: z.object({ settled: z.int().min(0) }),
  mutates: true,
})

export const skip = defineAction({
  name: 'todo.skip',
  everyday: true,
  label: 'Skip for now',
  description:
    '"Not now": sends a task to the back of today\'s order for the rest of the day and returns the next pick. Nothing else changes: it stays on its day. To move it off today, call todo_plan.',
  input: z.object({ id: taskId }),
  output: z.object({ task: Task, next: Task.nullable() }),
  mutates: true,
})

export const remove = defineAction({
  name: 'todo.remove',
  everyday: true,
  label: 'Drop a task',
  description:
    'Takes an open task off the list without doing it. It is kept in the history as dropped, and todo_reopen puts it back. On a task that is already done or dropped, it deletes it from the history for good.',
  input: z.object({ id: taskId }),
  output: z.object({ removed: z.boolean() }),
  mutates: true,
  risk: 'delete',
})

// ---------------------------------------------------------------------------------------------
// Areas

export const setArea = defineAction({
  name: 'todo.setArea',
  label: 'Set an area',
  description:
    'Makes a to-do area or changes one: its name and colour. Use it when the owner says "make a Garden area" or "make Home green". Returns the area.',
  input: z.object({
    area: areaRef,
    color: AreaColor.optional().describe(
      'Its colour, by name; a free one when not given. Pick the nearest for a colour the owner names: green is sage or jade, red or pink is rose or berry, purple is orchid or indigo, brown is clay, yellow is sand or olive, grey is slate.',
    ),
    minutes: z
      .int()
      .min(1)
      .max(MAX_BLOCK_MINUTES)
      .nullable()
      .optional()
      .describe("The block length for its tasks that set none; null takes the owner's default."),
    rename: z
      .string()
      .min(1)
      .max(MAX_AREA_NAME_CHARS)
      .optional()
      .describe('A new name for an area that exists.'),
  }),
  output: Area,
  mutates: true,
})

export const removeArea = defineAction({
  name: 'todo.removeArea',
  label: 'Delete an area',
  description:
    'Deletes a to-do area. Its tasks stay on the list, in no area. Returns whether one was deleted.',
  input: z.object({ area: areaRef.describe('The area to delete, by its name or id.') }),
  output: z.object({ removed: z.boolean() }),
  mutates: true,
  risk: 'delete',
})

// ---------------------------------------------------------------------------------------------
// Rooms (ADR-0055, point 8)

/** A room with its open tasks, as todo.rooms answers it. */
export const RoomList = Room.extend({ tasks: z.array(Task) })
export type RoomList = z.infer<typeof RoomList>

export const rooms = defineAction({
  name: 'todo.rooms',
  label: 'Show the rooms',
  description:
    'The rooms of the owner\'s home with what is left in each: its open tasks, how many were done lately, the day one was last done, and quiet true for a room with nothing done in it for quietAfterDays or longer. Call it when the owner asks "what is left in the kitchen?", "which rooms have I left alone?" or about a room by name; pass room to answer one room only. A quiet room is said plainly, never as a failure. An empty list means the owner has not set up their rooms yet.',
  input: z.object({ room: roomRef.optional() }),
  output: z.object({
    today: z.iso.date(),
    /** The owner's `roomQuietDays`. */
    quietAfterDays: z.int().min(1),
    rooms: z.array(RoomList),
  }),
})

export const setRooms = defineAction({
  name: 'todo.setRooms',
  label: 'Set up the rooms',
  description:
    'Sets the rooms of the home in one go: the whole list, in order. A name that is already a room (case and spacing ignored) keeps its tasks; a new name is added; a room left out is removed, and its tasks stay on the list in no room. Use it only when the owner lists their rooms or asks to add or remove one: read todo_rooms first and pass the whole list, changed. To rename one, call todo_renameRoom. Returns the rooms.',
  input: z.object({
    rooms: z
      .array(z.string().min(1).max(MAX_ROOM_NAME_CHARS))
      .max(MAX_ROOMS)
      .describe('Every room, by name, in the order the owner gave them.'),
  }),
  output: z.object({ rooms: z.array(Room) }),
  mutates: true,
})

export const renameRoom = defineAction({
  name: 'todo.renameRoom',
  label: 'Rename a room',
  description: 'Renames a room; its tasks stay in it. Returns the room.',
  input: z.object({
    room: roomRef,
    name: z.string().min(1).max(MAX_ROOM_NAME_CHARS).describe('The new name.'),
  }),
  output: Room,
  mutates: true,
})

// ---------------------------------------------------------------------------------------------
// Timers and the rotation

export const start = defineAction({
  name: 'todo.start',
  everyday: true,
  label: 'Start a timer',
  description:
    'Starts the timer on a task, on any day or in the Backlog: by id, by its title (one is added on today if no open task has it), or on the next pick from today\'s list when neither is given. When the owner says they are starting something now ("going to sweep the porch", "starting the laundry"), call it with that as the title and untimed true, plus its area: the one they named, else the one from todo_areas it plainly belongs in, else none (it then goes in "Other"; never ask which): it counts up until they say they are done, and then todo_stop with outcome done marks it done and keeps the time. Pass minutes instead only when they give a length ("sort the mail for 15 minutes"). A running block ends first, as switched. Returns the block.',
  input: z.object({
    id: taskId.optional(),
    title: z
      .string()
      .min(1)
      .max(MAX_TITLE_CHARS)
      .optional()
      .describe('What to work on, when there is no task id.'),
    area: areaRef.optional(),
    minutes: minutes.optional(),
    untimed: z
      .boolean()
      .optional()
      .describe(
        'True for no set length: the timer counts up until it is stopped. Leave it out when minutes is given.',
      ),
  }),
  output: Session,
  mutates: true,
})

export const takeBreak = defineAction({
  name: 'todo.takeBreak',
  label: 'Take a break',
  description: 'Starts a break timer, ending a running block first. Returns the break.',
  input: z.object({
    minutes: z
      .int()
      .min(1)
      .max(60)
      .optional()
      .describe("How long; the owner's break length when not given."),
  }),
  output: Session,
  mutates: true,
})

export const stop = defineAction({
  name: 'todo.stop',
  everyday: true,
  label: 'Stop the timer',
  description:
    'Ends the running timer: "done" also marks its task done, "switched" moves on, "stopped" just stops. When the owner says they are done or finished with what they started ("done", "finished sweeping"), call it with outcome done: the task is marked done and its minutes are kept in the history. Returns the block (startedAt to endedAt is how long it took) and the next pick; ended is null when no timer was running.',
  input: z.object({
    outcome: z
      .enum(['done', 'switched', 'stopped'])
      .default('stopped')
      .describe('How it ended: done, switched or stopped.'),
  }),
  output: z.object({ ended: Session.nullable(), next: Task.nullable() }),
  mutates: true,
})

export const extend = defineAction({
  name: 'todo.extend',
  label: 'More time',
  description: 'Adds minutes to the running timer. Returns the block.',
  input: z.object({
    minutes: z.int().min(1).max(120).default(5).describe('How many minutes to add.'),
  }),
  output: Session,
  mutates: true,
})

export const pause = defineAction({
  name: 'todo.pause',
  everyday: true,
  label: 'Pause the timer',
  description:
    'Pauses the running timer ("pause", "hold the timer"): the time left is held, no time\'s-up is sent and the pause is not counted, until todo_resume. Returns the block.',
  input: z.object({}),
  output: Session,
  mutates: true,
})

export const resume = defineAction({
  name: 'todo.resume',
  label: 'Resume the timer',
  description:
    'Resumes a paused timer ("resume", "unpause", "back to it") with the time it had left. Never todo_start for that: it would begin a new block. Returns the block.',
  input: z.object({}),
  output: Session,
  mutates: true,
})

export const closeDay = defineAction({
  name: 'todo.closeDay',
  label: 'Done for today',
  description:
    'Closes the day out: ends a running block, stops offering a next task for today, and answers the day in one line. Open tasks just stay on their day. Starting another block opens the day again.',
  input: z.object({}),
  output: z.object({ line: z.string() }),
  mutates: true,
})

export const muteFinding = defineAction({
  name: 'todo.muteFinding',
  label: 'Not useful',
  description: 'Mutes one kind of pattern finding for 30 days. The widget only.',
  input: z.object({ kind: z.enum(FINDING_KINDS).describe('The finding kind to mute.') }),
  output: Settings,
  mutates: true,
  tool: false,
})

export const setSettings = defineAction({
  name: 'todo.setSettings',
  label: 'Change the timer settings',
  description:
    "Changes the to-do timer's defaults: the block length, the break length, the chime and the most blocks a day. Returns the settings.",
  input: z.object({
    blockMinutes: z.int().min(1).max(MAX_BLOCK_MINUTES).optional().describe('The default block.'),
    breakMinutes: z.int().min(1).max(60).optional().describe('The default break.'),
    chime: z.boolean().optional().describe('Whether the widget chimes when time is up.'),
    dayCap: z
      .int()
      .min(1)
      .max(48)
      .nullable()
      .optional()
      .describe('The most work blocks a day; null for no cap.'),
    roomQuietDays: z
      .int()
      .min(1)
      .max(365)
      .optional()
      .describe('After how many days with nothing done in it a room counts as quiet.'),
  }),
  output: Settings,
  mutates: true,
})

// ---------------------------------------------------------------------------------------------
// Memory

export const remember = defineAction({
  name: 'todo.remember',
  label: 'Keep a note',
  description:
    'Keeps a note about how the owner works best, such as "admin goes better before noon"; patterns and the insights read them. Not for things to do: those are todo_add. Returns the note.',
  input: z.object({
    text: z.string().min(1).max(300).describe('The note, in one sentence.'),
  }),
  output: Note,
  mutates: true,
})

export const forget = defineAction({
  name: 'todo.forget',
  label: 'Delete a note',
  description: 'Deletes one of the notes about how the owner works.',
  input: z.object({ id: z.string().min(1).max(64).describe('The note id, from todo_notes.') }),
  output: z.object({ removed: z.boolean() }),
  mutates: true,
  risk: 'delete',
})

// ---------------------------------------------------------------------------------------------
// The shopping list: things to buy, kept apart from the tasks (no timer, area or rotation)

const shopRef = {
  id: z.string().min(1).max(64).optional().describe('The line id, from todo_shopping.'),
  name: z
    .string()
    .min(1)
    .max(MAX_TITLE_CHARS)
    .optional()
    .describe('The line by its name ("milk"), when there is no id.'),
}

export const shopping = defineAction({
  name: 'todo.shopping',
  everyday: true,
  label: 'Show the shopping list',
  description:
    "The owner's shopping list: the things to buy, oldest first, with how many, and the last 20 bought, newest first. Call it when the owner asks what is on their shopping list or what they need to buy. Things to buy are never tasks.",
  input: z.object({}),
  output: Shopping,
})

export const shopAdd = defineAction({
  name: 'todo.shopAdd',
  everyday: true,
  label: 'Add to the shopping list',
  description:
    'Adds things to the shopping list, several at once: "add milk and two cartons of eggs to the shopping list" is one call with milk and eggs (quantity 2). A thing already on the list gets its quantity added instead of a second line. Returns the lines added or grown. Use it for things to buy, never todo_add.',
  input: z.object({
    items: z
      .array(
        z.object({
          name: z
            .string()
            .min(1)
            .max(MAX_TITLE_CHARS)
            .describe('The thing to buy, in a few words, such as "oat milk".'),
          quantity: z
            .int()
            .min(1)
            .max(MAX_SHOP_QUANTITY)
            .optional()
            .describe('How many; 1 when not given.'),
          note: z
            .string()
            .max(MAX_NOTE_CHARS)
            .optional()
            .describe('Anything else worth keeping with it, such as a brand.'),
        }),
      )
      .min(1)
      .max(MAX_SHOP_ADD)
      .describe('The things to buy, one entry each.'),
    via: z.enum(['widget']).optional().describe('Set only by the widget; leave it out.'),
  }),
  output: z.object({ added: z.array(ShopItem) }),
  mutates: true,
})

export const shopBought = defineAction({
  name: 'todo.shopBought',
  everyday: true,
  label: 'Tick it bought',
  description:
    'Ticks a shopping line bought, by id or by name; bought false puts a bought line back on the list. Returns the line, and left: how many lines are still to buy after the change, so say that number rather than guessing whether the list is clear.',
  input: z.object({
    ...shopRef,
    bought: z.boolean().default(true).describe('false puts a bought line back on the list.'),
  }),
  output: ShopItem.extend({ left: ShopLeft }),
  mutates: true,
})

export const shopRemove = defineAction({
  name: 'todo.shopRemove',
  label: 'Take off the shopping list',
  description:
    'Takes a line off the shopping list without buying it, by id or by name. Returns whether one was taken off, and left: how many lines are still to buy after it.',
  input: z.object(shopRef),
  output: z.object({ removed: z.boolean(), left: ShopLeft }),
  mutates: true,
  risk: 'delete',
})

export const shopPrices = defineAction({
  name: 'todo.shopPrices',
  label: 'Price the shopping list',
  description:
    "Where each thing on the owner's shopping list is cheapest and for how much, read from the Deals portal at the time (its hunts and what the owner last paid), whether that price is fresh or being looked up, and the stores to buy at with their subtotals, cheapest first. Call it when the owner asks where their shopping list is cheapest or what it costs. available is false when the Deals portal is off. To look up the lines with no fresh price, call deals_findMany with their names.",
  outside: true,
  input: z.object({}),
  output: ShopPrices,
})

export const shopLookUp = defineAction({
  name: 'todo.shopLookUp',
  label: 'Look up prices',
  description:
    "Asks the Deals portal to look up the shopping list's things that have no fresh price, only as many as today's AI budget holds. It only queues: the prices show on the list in a few minutes. Returns a note to pass on.",
  input: z.object({}),
  output: z.object({
    note: z.string(),
    queued: z.int().min(0).describe('How many look-ups were queued.'),
  }),
  mutates: true,
  // The widget's and the bot's press only: core runs another portal's ask write only in a chain
  // the owner started there, so Silas calls deals.findMany itself, which asks first.
  tool: false,
  automatable: false,
})

// ---------------------------------------------------------------------------------------------
// The Daily list (#1473): things done every day, kept apart from the tasks (no day, area, timer,
// rotation or count), each ticked once a Daily day. A Daily day turns at 04:00 on the owner's
// clock (DAILY_TURNS_AT).

const dailyRef = z
  .string()
  .min(1)
  .max(MAX_DAILY_TITLE_CHARS)
  .describe(
    'The Daily item, by its id (todo_board\'s daily, or todo_daily) or its title ("Item A").',
  )

export const daily = defineAction({
  name: 'todo.daily',
  label: 'Show the Daily list',
  description:
    "The owner's Daily list: the few things they do every day, apart from the tasks, each with whether it is ticked on today's Daily day (it turns at 04:00, so a tick after midnight counts for the night before), and how many are done. todo_board carries the same list as daily. Daily items are never tasks: tick one with todo_dailyTick.",
  input: z.object({}),
  output: Daily,
})

export const dailyTick = defineAction({
  name: 'todo.dailyTick',
  everyday: true,
  label: 'Tick a Daily item',
  description:
    'Ticks an item of the Daily list done for today\'s Daily day, by id or title: "did Item A", "Item A done". done false unticks it. A Daily day turns at 04:00, so a tick after midnight counts for the day before. Ticking it twice is ticking once. A Daily item is not a task: never todo_done for it. Returns the item, the Daily day and whether it is now done.',
  input: z.object({
    item: dailyRef,
    done: z.boolean().default(true).describe("false unticks it for today's Daily day."),
  }),
  output: z.object({ id: z.string(), title: z.string(), day: z.iso.date(), done: z.boolean() }),
  mutates: true,
})

export const dailySet = defineAction({
  name: 'todo.dailySet',
  label: 'Add or rename a Daily item',
  description:
    'Adds an item to the Daily list, the few things the owner does every day ("add Item A to my daily list"), or with item renames that one. Not for tasks (todo_add) or things to buy (todo_shopAdd). A title already on the list, in any case or spacing, adds nothing: that item comes back with already true, so say it is already there. At most 30 items. Returns the item.',
  input: z.object({
    item: dailyRef
      .optional()
      .describe('The item to rename, by its id or title; leave it out to add one.'),
    title: z
      .string()
      .min(1)
      .max(MAX_DAILY_TITLE_CHARS)
      .describe('What to do every day, in a few words.'),
  }),
  output: z.object({
    id: z.string(),
    title: z.string(),
    already: z
      .literal(true)
      .optional()
      .describe('Present when an item already had this title: nothing was added.'),
  }),
  mutates: true,
})

export const dailyRemove = defineAction({
  name: 'todo.dailyRemove',
  label: 'Take off the Daily list',
  description:
    'Takes an item off the Daily list, by id or title. Its past ticks stay. Returns its id and whether it was taken off: false when it was off already.',
  input: z.object({ item: dailyRef }),
  output: z.object({ id: z.string(), removed: z.boolean() }),
  mutates: true,
  risk: 'delete',
})

/** The Daily items as choices, for an automation's item setting. */
export const dailyItems = defineAction({
  name: 'todo.dailyItems',
  label: 'List the Daily items',
  description:
    "The owner's Daily items as choices, for an automation's item setting and Red Light's bulb box: one per item on the list, in its order, with the lock nudge whose goals are keyed by their ids.",
  input: z.object({}),
  output: z.object({
    // An id in an automation's choice pattern: an item's id is a UUID.
    choices: z.array(z.object({ id: EventId, label: z.string() })).max(MAX_DAILY_ITEMS),
    /**
     * The lock nudge an item's red light is a goal of (ADR-0094), its key the item's id: Red
     * Light's bulb box sets one with it, so it never spells another portal's nudge (#1475).
     */
    nudge: z.string(),
  }),
  tool: false,
})

/** One Daily item, now: for a rule such as "hold the light until Item A is done". */
export const dailyDue = defineAction({
  name: 'todo.dailyDue',
  label: 'A Daily item today',
  description:
    "Whether one Daily item (by its id from todo.dailyItems) is done on today's Daily day, for an automation's check. known: the item is on the Daily list. done: it is ticked on today's Daily day (which turns at 04:00). An item it doesn't know answers both false, never an error. What ends it: the event todo.dailyDone whose itemId is the item's.",
  input: z.object({ item: dailyRef }),
  output: z.object({ known: z.boolean(), done: z.boolean() }),
  tool: false,
  check: true,
})

// ---------------------------------------------------------------------------------------------
// The widget's AI buttons: never Silas's tools (core refuses ctx.ai inside a tool call, #138)

export const PHOTO_TYPES = AI_IMAGE_TYPES
/** The most a widget photo may be, before base64: it downsizes first, so this is generous. */
export const MAX_PHOTO_BYTES = Math.floor((5 * 1024 * 1024 * 3) / 4)

export const fromPhoto = defineAction({
  name: 'todo.fromPhoto',
  label: 'A list from a photo',
  description:
    "Keeps a photo (a messy room, a pile of mail) in the data home with its room and date, then asks Claude, capped, for a few tips and a list of tasks to work out: the same path a photo sent to the bot takes. Nothing is added to the to-do list. The photo is kept even when Claude can't be asked. The widget only.",
  input: z.object({
    image: z
      .base64()
      .max(Math.ceil((MAX_PHOTO_BYTES * 4) / 3) + 4)
      .describe('The photo, base64.'),
    mediaType: z.enum(PHOTO_TYPES).describe('The photo type.'),
    question: z
      .string()
      .max(300)
      .default('')
      .describe('What the owner wants to know, if anything.'),
    room: roomRef.optional().describe('The room the photo shows, by its name or id.'),
  }),
  output: PhotoAdvice,
  mutates: true,
  tool: false,
  automatable: false,
  timeoutMs: 90_000,
})

// ---------------------------------------------------------------------------------------------
// A photo's list, worked out by talking, and the room's photos (ADR-0057). None of these calls
// Claude: only todo.fromPhoto and the bot's photo claim do, so Silas may use them as tools (#138).

const suggestionId = z
  .string()
  .min(1)
  .max(64)
  .describe("The list's id, from todo_suggestion. Leave it out for the open one.")
const taskNumbers = z
  .array(z.int().min(1))
  .min(1)
  .max(MAX_SUGGESTED_TASKS)
  .describe("Tasks by their number in the list, as todo_suggestion shows them (each task's n).")

export const suggestion = defineAction({
  name: 'todo.suggestion',
  label: "Show the photo's list",
  description:
    'The list being worked out from a photo the owner sent: its numbered tasks (n, title, minutes), the tips, the room and the kept photo\'s id. Nothing in it is on the to-do list yet. Call it first whenever the owner talks about that list ("drop the second one", "make that one 10 minutes", "add them"), so the numbers are the stored ones and not from memory. Without an id it answers the open list: the newest list changed in the last day, while it is not yet added or put away; null once that one is added or put away, or when there is none.',
  input: z.object({ id: suggestionId.optional() }),
  output: z.object({ suggestion: PhotoAdvice.nullable() }),
})

export const suggestionEdit = defineAction({
  name: 'todo.suggestionEdit',
  label: "Change the photo's list",
  description:
    "Changes the list being worked out from a photo, never the to-do list: drop tasks by number, change a task's title or minutes, add tasks the owner names, set the room, or put the whole list away (discard; the photo stays kept). Make every change of one message in one call. A dropped number is never reused, and a new task gets the next number. Read todo_suggestion first for the numbers. Returns the list as it now stands: tell the owner the list, numbered, and that nothing is added yet.",
  input: z
    .object({
      id: suggestionId.optional(),
      drop: taskNumbers.optional(),
      change: z
        .array(
          z.object({
            n: z.int().min(1).describe("The task's number."),
            title: z.string().min(1).max(MAX_TITLE_CHARS).optional(),
            minutes: minutes.nullable().optional().describe('Its length; null for none.'),
          }),
        )
        .min(1)
        .max(MAX_SUGGESTED_TASKS)
        .optional()
        .describe('Tasks to change, each by its number, with a new title or length.'),
      add: z
        .array(
          z.object({
            title: z.string().min(1).max(MAX_TITLE_CHARS),
            minutes: minutes.optional(),
            area: areaRef.optional(),
          }),
        )
        .min(1)
        .max(MAX_SUGGESTED_TASKS)
        .optional()
        .describe(
          'Tasks the owner names to add to the list; each gets the next number. An area that is not one stays empty here.',
        ),
      room: taskRoom
        .optional()
        .describe(
          'The room the photo shows, by its name or id, when the owner says which: the photo is kept with it, and the tasks go in it when added. null for no room.',
        ),
      discard: z
        .literal(true)
        .optional()
        .describe('Puts the list away without adding anything. Only when the owner says so.'),
    })
    .refine(
      (v) =>
        v.drop !== undefined ||
        v.change !== undefined ||
        v.add !== undefined ||
        v.room !== undefined ||
        v.discard === true,
      'Say what to change.',
    ),
  output: PhotoAdvice,
  mutates: true,
})

export const suggestionAdd = defineAction({
  name: 'todo.suggestionAdd',
  label: "Add the photo's list",
  description:
    'Adds the tasks of the list worked out from a photo to the to-do list, in the photo\'s room unless a room is given, on today unless a day is given (null is the Backlog), and closes that list. Only when the owner\'s own message says to add them ("add them", "yes, put those on my list"): never on your own, and never because the list was just suggested or changed. Pass drop to leave some out in the same step ("add all but the third"). Pass only to add just those numbers ("put the first one on tomorrow"): the rest keep waiting on the list, which closes once nothing is left on it. A title an open task already has is not added again. Returns the tasks added, and in already the open tasks that were on the list before.',
  input: z.object({
    id: suggestionId.optional(),
    drop: taskNumbers.optional(),
    only: taskNumbers
      .optional()
      .describe(
        'Adds only these tasks, by their number in the list. The rest keep waiting and the list stays open until nothing is left on it. Leave it out to add every task left.',
      ),
    day: planDay.optional(),
    room: taskRoom
      .optional()
      .describe(
        "The room these tasks go in, by its name or id from todo_rooms, instead of the photo's own room; null for no room. Only a room the owner named.",
      ),
  }),
  output: z.object({ added: z.array(Task), already: z.array(Task) }),
  mutates: true,
})

const photoId = z.string().min(1).max(64).describe("The photo's id, from todo_roomPhotos.")

export const roomPhotos = defineAction({
  name: 'todo.roomPhotos',
  label: "Show a room's photos",
  description:
    'The photos kept of the owner\'s rooms, newest first: each with its id, room, day and one line on what it showed. Never the pictures themselves: to see one, call todo_lookAtRoomPhoto. Call it when the owner asks "when did I last take a photo of the office?" or how a room looked over time. Pass room for one room, or null for the photos in no room; leave it out for all of them.',
  input: z.object({
    room: taskRoom
      .optional()
      .describe('One room, by its name or id; null for the photos in no room.'),
    limit: z
      .int()
      .min(1)
      .max(MAX_ROOM_PHOTOS_READ)
      .default(12)
      .describe('How many photos to answer, newest first.'),
    offset: z
      .int()
      .min(0)
      .default(0)
      .describe('How many of the newest to skip, for the next page.'),
  }),
  output: z.object({ photos: z.array(RoomPhoto), total: z.int().min(0) }),
})

/** The most titles todo.lookAtRoomPhoto answers in each of its lists. */
export const MAX_LOOK_TITLES = 60

export const lookAtRoomPhoto = defineAction({
  name: 'todo.lookAtRoomPhoto',
  label: 'Look at a room photo again',
  description:
    'Puts one kept room photo in front of you again, so you see the picture itself and not only its one-line summary (ADR-0098). Call it whenever the owner asks you to look at a photo again, to find more to do in it, or asks anything about what a kept photo shows ("look at that garage photo again and find more to get it fully clean"): never answer that you cannot see a kept photo. Pass id (a photo\'s id from todo_roomPhotos, or a list\'s photoId from todo_suggestion), or room for that room\'s newest photo; leave both out for the newest photo of all. Returns its room and day, made (every task already made from it: the tasks of its lists, and what was put in its room since it was kept) and open (the open tasks in its room now). Then look at the picture: say what kind of room it is, and offer the next five of what is still missing for a full clean, never more than five at a time: first what is still out of place, then the room\'s usual jobs for what the picture shows (a kitchen: the dishes, the sink and tap, the counters, the stovetop, the appliance fronts, the bin, the floor), then a deep clean (inside the microwave, the oven, the fridge shelves, the cupboard fronts), each one action of 5 to 20 minutes, and never a task that made or open already has. The owner can also press "Ready for next 5?" under a photo\'s list, or type "next 5 from the garage photo", which To-do answers itself. To put the new ones on the list, call todo_addMany with that room: the tasks already there stay as they are, and nothing is reset. A picture is something the owner did not type, so after this call every change of the turn waits for their OK: say so.',
  input: z.object({
    id: photoId.optional(),
    room: roomRef
      .optional()
      .describe("That room's newest photo, by the room's name or id, when no id is given."),
  }),
  output: z.object({
    photo: RoomPhoto,
    /** The name of the room it is kept with; null for one in no room. */
    roomName: z.string().nullable(),
    /**
     * Every task already made from this photo: the tasks of each list made from it, as each last
     * stood, newest list first, then every task put in its room since it was kept, whatever
     * became of it.
     */
    made: z.array(z.string()).max(MAX_LOOK_TITLES),
    /** The open tasks in its room now; none when it is in no room. */
    open: z.array(z.string()).max(MAX_LOOK_TITLES),
    /** The picture, for the assistant's tool loop to put in front of Claude (the SDK's LookPhoto). */
    lookPhoto: LookPhoto,
  }),
  automatable: false,
})

export const roomPhoto = defineAction({
  name: 'todo.roomPhoto',
  label: 'One room photo',
  description: 'One kept room photo, as base64, for the widget to show. The widget only.',
  input: z.object({ id: photoId }),
  output: z.object({ type: z.string(), data: z.base64() }),
  tool: false,
  automatable: false,
})

export const placeRoomPhoto = defineAction({
  name: 'todo.placeRoomPhoto',
  label: 'Put a photo in a room',
  description:
    'Keeps a room photo with another room, when it was put in the wrong one or in none; null takes it out of its room. Returns the photo.',
  input: z.object({ id: photoId, room: taskRoom }),
  output: RoomPhoto,
  mutates: true,
})

export const removeRoomPhoto = defineAction({
  name: 'todo.removeRoomPhoto',
  label: 'Delete a room photo',
  description:
    "Deletes one kept room photo for good: the picture and its row. A list made from it stays, without its photo. The Photos portal's own copy of a photo sent to the bot is not touched.",
  input: z.object({ id: photoId }),
  output: z.object({ removed: z.boolean() }),
  mutates: true,
  risk: 'delete',
})

/** A step of a split: its title and minutes, as the owner left them in the review. */
export const SplitStep = z.object({
  title: z.string().trim().min(1).max(MAX_TITLE_CHARS),
  minutes: z.int().min(1).max(MAX_BLOCK_MINUTES),
})
export type SplitStep = z.infer<typeof SplitStep>

export const shrinkDraft = defineAction({
  name: 'todo.shrinkDraft',
  label: 'Suggest smaller steps',
  description:
    'Asks Claude, capped, for up to three small steps of ten minutes or less for an open task, and writes nothing: the widget shows them for the owner to change before todo.shrink splits the task. The widget only.',
  input: z.object({ id: taskId }),
  output: z.object({ steps: z.array(SplitStep).max(MAX_SUGGESTED_STEPS) }),
  // Not a read: each call is a capped Claude call, so it runs only when the owner presses.
  mutates: true,
  tool: false,
  automatable: false,
  timeoutMs: 60_000,
})

export const shrink = defineAction({
  name: 'todo.shrink',
  label: 'Shrink it',
  description:
    "Splits an open task into small steps, added in its place (same area, same day or the Backlog), and deletes the original. With steps, the owner's own from the review (no Claude); without, asks Claude, capped, for up to three. The widget only.",
  input: z.object({
    id: taskId,
    steps: z
      .array(SplitStep)
      .min(1)
      .max(MAX_SPLIT_STEPS)
      .optional()
      .describe('The steps to put in its place, as the owner left them.'),
  }),
  output: z.object({ steps: z.array(Task).max(MAX_SPLIT_STEPS), removed: z.string() }),
  mutates: true,
  tool: false,
  automatable: false,
  timeoutMs: 60_000,
})

export const askInsights = defineAction({
  name: 'todo.askInsights',
  label: 'What am I missing?',
  description:
    'Asks Claude, capped, to read the patterns and notes and answer what looks missed, what would save time and what to try. The widget only.',
  input: z.object({}),
  output: Insights,
  mutates: true,
  tool: false,
  automatable: false,
  timeoutMs: 90_000,
})

// ---------------------------------------------------------------------------------------------
// Events

/** For the portal's own widget: something changed, so read the board again. */
export const updated = defineEvent({
  topic: 'todo.updated',
  description:
    'Sent when the list, the areas or the timer change, or the shopping list or the Daily list.',
  payload: z.object({ at: z.iso.datetime() }),
})

/**
 * A shopping line ticked bought. Its name is not here: a named event holds ids, numbers and times
 * only (ADR-0026), so a listener reads the line's name from todo.shopping by its id.
 */
export const itemBought = defineEvent({
  topic: 'todo.itemBought',
  description:
    'Sent when a shopping line is ticked bought, with its id and how many; todo.shopping has its name.',
  payload: z.object({
    itemId: EventId,
    quantity: z.int().min(1).max(MAX_SHOP_QUANTITY),
    at: z.iso.datetime(),
  }),
  retain: false,
})

/**
 * A Daily item ticked done (#1473), once per tick. Its title is not here: a named event holds ids,
 * dates and times only (ADR-0026), so a listener reads it from todo.daily by its id. The Daily
 * nudge's light rules end on it (#1475).
 */
export const dailyDone = defineEvent({
  topic: 'todo.dailyDone',
  description:
    'Sent when a Daily item is ticked done, with its id and the Daily day it counts for; todo.daily has its title.',
  payload: z.object({ itemId: EventId, day: z.iso.date(), at: z.iso.datetime() }),
  retain: false,
})

// Named events (ADR-0026): ids, numbers, enums and times only.
export const added = defineEvent({
  topic: 'todo.added',
  description: 'Sent when a task is added.',
  payload: z.object({ taskId: EventId, areaId: EventId.nullable(), at: z.iso.datetime() }),
  retain: false,
})

export const taskDone = defineEvent({
  topic: 'todo.taskDone',
  description:
    'Sent when a task is marked done, with its room when it has one and the chore id its copies share.',
  payload: z.object({
    taskId: EventId,
    areaId: EventId.nullable(),
    /** The task's room: the neglected-room cue of that room ends on it. */
    roomId: EventId.nullable(),
    /** The id a repeating chore keeps across its copies (a one-off's own id), as todo.tasks lists it. */
    choreId: EventId,
    at: z.iso.datetime(),
  }),
  retain: false,
})

export const timerStarted = defineEvent({
  topic: 'todo.timerStarted',
  description: 'Sent when a block or a break starts, with its length and end.',
  payload: z.object({
    sessionId: EventId,
    kind: z.enum(SESSION_KINDS),
    minutes: z.int().min(1),
    endsAt: z.iso.datetime(),
  }),
  retain: false,
})

export const timeUp = defineEvent({
  topic: 'todo.timeUp',
  description: "Sent once when a running block's time runs out.",
  payload: z.object({ sessionId: EventId, kind: z.enum(SESSION_KINDS), at: z.iso.datetime() }),
  retain: false,
})

export const timerEnded = defineEvent({
  topic: 'todo.timerEnded',
  description: 'Sent when a block or a break ends, with how it ended and its minutes.',
  payload: z.object({
    sessionId: EventId,
    kind: z.enum(SESSION_KINDS),
    outcome: z.enum(SESSION_OUTCOMES),
    minutes: z.int().min(0),
    at: z.iso.datetime(),
  }),
  retain: false,
})
