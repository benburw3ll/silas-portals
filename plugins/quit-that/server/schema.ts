// Quit That's tables (ADR-0012, ADR-0013: the database is the only copy). After a change run
// `pnpm --filter @silas/plugin-quit-that db:generate --name <what-changed>` and commit the
// new folder under migrations/. Never edit a migration that has been merged.
import { sql } from 'drizzle-orm'
import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

/** A benefit of waiting, from the moment of the last use. */
export interface BenefitRow {
  afterMinutes: number
  kind: 'mental' | 'physical'
  text: string
}

/** A named amount the owner logs with one tap: today a product at its default size (#1356). */
export interface PresetRow {
  name: string
  amount: number
}

/**
 * One size of a product the owner OK'd, in the product's size unit, with an optional name
 * ("session"); its own `dose`, in the habit's unit, overrides the product's dose per unit × size.
 */
export interface SizeRow {
  size: number
  name: string | null
  dose: number | null
}

/** Who a product's figure or effects text came from: the owner, or a source looked up (#1363). */
const BASES = ['owner', 'sourced'] as const

/** One habit the owner is quitting or cutting down on, with its step-down plan. */
export const habits = sqliteTable('quit_that_habits', {
  /** A short random id; buttons and Telegram commands carry it, never the name. */
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** Other words that, sent alone to the bot, start a check-in. */
  aliases: text('aliases', { mode: 'json' }).$type<string[]>().notNull(),
  sort: integer('sort').notNull(),
  /**
   * The plan's mode (#1357): a step-down plan, or tracking only with no limit, whose other plan
   * fields are kept unused so switching back restores them.
   */
  planMode: text('plan_mode', { enum: ['step-down', 'track'] })
    .notNull()
    .default('step-down'),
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
  /** The label amounts are counted in, such as "units"; null when none is set. */
  amountUnit: text('amount_unit'),
  /**
   * The named amounts from before products (#1356): the products migration made each one a
   * product, and nothing writes it since. active() fills a row's `presets` from its products.
   */
  presets: text('presets', { mode: 'json' })
    .$type<PresetRow[]>()
    .notNull()
    .default(sql`'[]'`),
  /** What the daily limit counts: uses (the default) or the amount. */
  limitBy: text('limit_by', { enum: ['uses', 'amount'] })
    .notNull()
    .default('uses'),
  /** One line of the easing summary in every check-in (#445); on by default. */
  easingLine: integer('easing_line', { mode: 'boolean' }).notNull().default(true),
  /** The inspiring lines check-ins last showed (#446): up to 5 template ids, newest first. */
  recentLines: text('recent_lines', { mode: 'json' })
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'`),
  /** A cue before the habit's usual hours (#514); off by default. */
  cueBefore: integer('cue_before', { mode: 'boolean' }).notNull().default(false),
  /** How that cue comes: a message, or a light cue then the message. */
  cueLadder: text('cue_ladder', { enum: ['message', 'cue'] })
    .notNull()
    .default('message'),
  /** Its products' doses come from their potency (#1356): a lookup asks for the potency. */
  byPotency: integer('by_potency', { mode: 'boolean' }).notNull().default(false),
  /** The owner's half-life for the "in you now" estimate (#1362), in minutes; null for none. */
  halfLifeMinutes: integer('half_life_minutes'),
  createdAt: text('created_at').notNull(),
  archivedAt: text('archived_at'),
})

/**
 * What a habit is had as (#1356): a product with its sizes and its dose per size unit, in the
 * habit's unit, given directly or from its potency. A new substance is data here, never code.
 */
export const products = sqliteTable(
  'quit_that_products',
  {
    /** Buttons and tools carry it, never the name. */
    id: integer('id').primaryKey({ autoIncrement: true }),
    habitId: text('habit_id')
      .notNull()
      .references(() => habits.id),
    name: text('name').notNull(),
    /** Up to 5 other names; names and aliases are unique across habits and products. */
    aliases: text('aliases', { mode: 'json' }).$type<string[]>().notNull(),
    /** What sizes are given in: a mass (mg, g), a volume (ml) or a count ("piece"). */
    sizeUnit: text('size_unit').notNull(),
    /** The dose in the habit's unit per one size unit. */
    concentration: real('concentration').notNull(),
    /** The share of the size that is the dose, 0 < p ≤ 100; null for a dose given directly. */
    potencyPercent: real('potency_percent'),
    /** Up to 8 sizes the owner OK'd; the first is the default. */
    sizes: text('sizes', { mode: 'json' }).$type<SizeRow[]>().notNull(),
    /** A short text on its effects, at most 500 characters, and who it came from. */
    effects: text('effects'),
    effectsBy: text('effects_by', { enum: BASES }),
    /** Who the dose or potency came from; a source's title, https link and year when sourced. */
    basis: text('basis', { enum: BASES }).notNull(),
    sourceTitle: text('source_title'),
    sourceUrl: text('source_url'),
    sourceYear: integer('source_year'),
    /** The owner's order; the first active product is the default. */
    sort: integer('sort').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    archivedAt: text('archived_at'),
  },
  (t) => [index('quit_that_products_habit').on(t.habitId, t.sort)],
)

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
    /**
     * How much, in the habit's unit, as logged; null when not given, as for every entry from
     * before. A product changed later rewrites it only when asked (`fixPast`).
     */
    amount: real('amount'),
    /** The product's (or before #1356 the preset's) name at the time, when logged with one. */
    method: text('method'),
    /** The product it was had as (#1356), and its size in the product's size unit. */
    productId: integer('product_id').references(() => products.id),
    size: real('size'),
    /** When it was logged, in UTC: undo works for a while after this. */
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('quit_that_entries_check_in').on(t.habitId, t.checkInId),
    index('quit_that_entries_habit_day').on(t.habitId, t.day),
  ],
)

/**
 * One researched finding for a habit (#444), imported from a research file as a proposal; only
 * the owner's approval puts it into the check-in. Its text and link live here only (ADR-0013).
 */
export const evidence = sqliteTable(
  'quit_that_evidence',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    habitId: text('habit_id')
      .notNull()
      .references(() => habits.id),
    claim: text('claim').notNull(),
    /** The window it holds for, in minutes after the last use: from inclusive, to exclusive. */
    fromMinutes: integer('from_minutes').notNull(),
    toMinutes: integer('to_minutes').notNull(),
    kind: text('kind', { enum: ['mental', 'physical'] }).notNull(),
    /** A benefit of waiting, or how long cravings or the body's response take to ease. */
    topic: text('topic', { enum: ['benefit', 'recovery'] }).notNull(),
    strength: text('strength', { enum: ['strong', 'moderate', 'weak'] }).notNull(),
    sourceTitle: text('source_title').notNull(),
    sourceYear: integer('source_year').notNull(),
    /** An https link, as `new URL()` writes it. */
    sourceUrl: text('source_url').notNull(),
    status: text('status', { enum: ['proposed', 'approved', 'rejected'] }).notNull(),
    createdAt: text('created_at').notNull(),
    reviewedAt: text('reviewed_at'),
  },
  (t) => [
    index('quit_that_evidence_habit_status').on(t.habitId, t.status),
    uniqueIndex('quit_that_evidence_claim_source').on(t.habitId, t.claim, t.sourceUrl),
  ],
)

/**
 * Where a dose waiting for the owner's OK stands (#1360, #1363): `queued` and `running` for a
 * new product's web lookup, `found` with a figure (a lookup's, or a known product's new size
 * scaled), `failed` with a reason code, then `logged`, `cancelled` or `expired` (24 hours on).
 */
const LOOKUP_STATUSES = [
  'queued',
  'running',
  'found',
  'failed',
  'logged',
  'cancelled',
  'expired',
] as const
/** The statuses that still wait for the owner, or for the lookup job. */
export const WAITING = ['queued', 'running', 'found', 'failed'] as const

/**
 * A dose that waits for the owner's OK before anything is logged or saved (#1360): a known
 * product in a size not seen before (its dose scaled), or a product looked up on the web (#1363,
 * ADR-0083). Its source and effects text live here and in the alert only.
 */
export const lookups = sqliteTable(
  'quit_that_lookups',
  {
    /** The confirm alert's key and its buttons carry it, never the name. */
    id: integer('id').primaryKey({ autoIncrement: true }),
    habitId: text('habit_id')
      .notNull()
      .references(() => habits.id),
    /** The known product in a new size; null for a product to look up. */
    productId: integer('product_id').references(() => products.id),
    /** The product's name as the owner said it. */
    name: text('name').notNull(),
    /** The size had, in `size_unit`, and its name when given by one; null when not said. */
    size: real('size'),
    sizeName: text('size_name'),
    sizeUnit: text('size_unit'),
    /** How many were had, 1 to 10, and when (UTC) and on which owner's day. */
    uses: integer('uses').notNull(),
    at: text('at').notNull(),
    day: text('day').notNull(),
    status: text('status', { enum: LOOKUP_STATUSES }).notNull(),
    /** The dose was scaled from a known size (`scaled_from`) by arithmetic, with no lookup. */
    scaled: integer('scaled', { mode: 'boolean' }).notNull().default(false),
    scaledFrom: real('scaled_from'),
    /** The figure found: the dose for the size had, or the dose per size unit, or a potency. */
    dose: real('dose'),
    concentration: real('concentration'),
    potencyPercent: real('potency_percent'),
    /** Effects text from a source, at most 300 characters; never a Claude tool's output. */
    effects: text('effects'),
    sourceTitle: text('source_title'),
    /** An https link whose site the search returned. */
    sourceUrl: text('source_url'),
    sourceYear: integer('source_year'),
    /** Why it failed: a code (not_found, bad_reply, caps, blocked, stopped). */
    reason: text('reason'),
    /** What the lookup cost, in US dollars. */
    usd: real('usd').notNull().default(0),
    createdAt: text('created_at').notNull(),
    /** When the lookup job took it: a run a restart left behind is found by it. */
    startedAt: text('started_at'),
    settledAt: text('settled_at'),
  },
  (t) => [
    index('quit_that_lookups_status').on(t.status, t.createdAt),
    index('quit_that_lookups_habit').on(t.habitId, t.status),
  ],
)

/**
 * A sober counter: a name over a list of streaks. Buttons, the alert's key and events carry its
 * id, never its name.
 */
export const soberCounters = sqliteTable('quit_that_sober_counters', {
  /** A UUIDv7 (ADR-0020 rule 4). */
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** The owner's order; the first active one is the console card's. */
  sort: integer('sort').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  archivedAt: text('archived_at'),
})

/**
 * One streak of a sober counter, from its sober date to the reset that ended it; the open one has
 * no end. A reset ends the open streak and starts the next at the same moment, not yet confirmed:
 * the day after, the owner is asked whether they are still not sober. "Yes" moves this streak's
 * start to the answer's moment, "No" confirms it. Every streak is kept, so the history only grows.
 */
export const soberStreaks = sqliteTable(
  'quit_that_sober_streaks',
  {
    /** A UUIDv7. */
    id: text('id').primaryKey(),
    counterId: text('counter_id')
      .notNull()
      .references(() => soberCounters.id),
    /** The sober date and time (UTC), and the owner's day it fell on. */
    startedAt: text('started_at').notNull(),
    startDay: text('start_day').notNull(),
    /** The reset that ended it (UTC) and its owner's day; null while it runs. */
    endedAt: text('ended_at'),
    endDay: text('end_day'),
    /**
     * When the owner confirmed it: at once for a date they set, on "No, I'm sober" for one a reset
     * began; null while that question is still open.
     */
    confirmedAt: text('confirmed_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    index('quit_that_sober_streaks_counter').on(t.counterId, t.startedAt),
    // One open streak a counter: a second reset at the same moment can't start another.
    uniqueIndex('quit_that_sober_streaks_open')
      .on(t.counterId)
      .where(sql`ended_at is null`),
  ],
)
