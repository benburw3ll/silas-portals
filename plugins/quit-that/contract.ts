// Quit That's public contract: what its widget, the assistant and HTTP callers see. No server
// code here, so the widget imports it too. Names are public: once released, renaming an action
// or event needs an alias.
//
// The owner keeps habits to quit or cut down on. Before each use they check in (the widget, or
// the habit's name sent alone to the bot), see where they stand, then log "had" or "waited".
// Each habit has a step-down plan: a daily limit that drops on a schedule down to a goal.
import { ALERT_STATUSES, defineAction, defineEvent, EventId } from '@silas/sdk'
import { z } from 'zod'

export const MAX_HABITS = 20
export const MAX_ALIASES = 5
export const MAX_BENEFITS = 30
export const MAX_PRESETS = 5
/** The most active products a habit has, sizes a product has, and characters of its effects. */
export const MAX_PRODUCTS = 40
export const MAX_SIZES = 8
export const MAX_EFFECTS = 500
/** The days a product's `uses30` counts, today included. */
export const PRODUCT_USE_DAYS = 30
/** How long after logging an entry it can still be undone. */
export const UNDO_MINUTES = 30
/** How far back an entry may be logged after the fact. */
export const MAX_BACKDATE_DAYS = 7
/** The baseline week a plan without a start limit measures first. */
export const BASELINE_DAYS = 7
/** A step is held when the limit was passed on more days than this in its period. */
export const HOLD_AFTER_DAYS_OVER = 2

const Day = z.iso.date()
const At = z.iso.datetime()
const Count = z.number().int().min(0)

export const Verdict = z.enum(['measuring', 'moderation', 'cutting-down', 'excessive'])
export const Kind = z.enum(['had', 'waited'])

const HabitRef = z
  .string()
  .min(1)
  .max(64)
  .describe('The habit: its name, one of its aliases, or its id.')
const Name = z.string().min(1).max(40)
const Aliases = z
  .array(z.string().min(1).max(40))
  .max(MAX_ALIASES)
  .describe('Other words that, sent alone to the bot, start a check-in for this habit.')

export const Benefit = z.object({
  afterMinutes: z
    .number()
    .int()
    .min(1)
    .max(525_600)
    .describe('Minutes after the last use when this benefit begins.'),
  kind: z.enum(['mental', 'physical']),
  text: z.string().min(1).max(200),
})

/** A step-down plan, or tracking only: counts with no limit, verdict or pacing (#1357). */
export const PlanMode = z.enum(['step-down', 'track'])
const PlanModeSetting = PlanMode.describe(
  '"step-down" (the default): a daily limit that steps down to the goal; "track": tracking only, counts and averages with no limit, verdict or pacing. A switch either way restarts the plan from today, and the other parts are kept for switching back.',
)

/** The highest limit and step a plan takes (#1358): a dose limit uses a small unit, such as mg. */
export const MAX_LIMIT = 100_000
export const MAX_STEP = 10_000

const PLAN_PARTS = {
  startLimit: z
    .number()
    .int()
    .min(0)
    .max(MAX_LIMIT)
    .nullable()
    .describe(
      'The first daily limit, or null to measure a baseline week first and start from its average.',
    ),
  goal: z
    .number()
    .int()
    .min(0)
    .max(MAX_LIMIT)
    .describe('The daily limit the plan steps down to; 0 means quitting.'),
  stepBy: z
    .number()
    .int()
    .min(1)
    .max(MAX_STEP)
    .describe('How much the daily limit drops at each step.'),
  stepEveryDays: z.number().int().min(1).max(60).describe('Days between steps.'),
}

export const PlanSettings = z.object({ mode: PlanModeSetting.default('step-down'), ...PLAN_PARTS })
/**
 * Some parts of a plan, as addHabit and updateHabit take them: no default for the mode, so a
 * change of another part never switches it.
 */
const PlanPatch = z.object({ mode: PlanModeSetting, ...PLAN_PARTS }).partial()

/** Minutes after midnight in the owner's day, for the waking window pacing spreads uses across. */
const MinuteOfDay = z.number().int().min(0).max(1440)
const WakeStart = MinuteOfDay.describe(
  "When the owner's day starts for pacing, in minutes after midnight (420 is 07:00).",
)
const WakeEnd = MinuteOfDay.describe(
  "When the owner's day ends for pacing, in minutes after midnight (1380 is 23:00).",
)
/** A waking window that ends before it starts is refused when both ends are given. */
const windowInOrder = (w: { wakeStart?: number | undefined; wakeEnd?: number | undefined }) =>
  w.wakeStart === undefined || w.wakeEnd === undefined || w.wakeStart < w.wakeEnd
const WINDOW_ORDER = { message: 'The day must start before it ends.', path: ['wakeEnd'] }

/**
 * A named amount, logged with one tap: since #1356 a product at its default size, the first five
 * of the habit's products in the owner's order.
 */
export const Preset = z.object({
  name: z.string().min(1).max(40),
  amount: z.number().gt(0).max(100_000),
})
/** What the daily limit counts: uses, or the amount logged. */
export const LimitBy = z.enum(['uses', 'amount'])
const Amount = z.number().gt(0).max(100_000)
const PresetName = z.string().min(1).max(40)
const AmountUnit = z
  .string()
  .min(1)
  .max(20)
  .nullable()
  .describe('The label amounts are counted in, such as "units"; null for none.')
const Presets = z
  .array(Preset)
  .max(MAX_PRESETS)
  .describe(
    'Products by name with the dose of one, names unique: a new name adds a product sized in pieces, a known one takes the new dose, and none is removed. The habit\'s first product is the size of "one more".',
  )
const LimitBySetting = LimitBy.describe(
  'What the daily limit counts: "uses" (the default) or "amount" (the total of the amounts).',
)
/** The half-life a habit may have for its "in you now" estimate (#1362): 10 minutes to a week. */
export const MIN_HALF_LIFE = 10
export const MAX_HALF_LIFE = 10_080
const HalfLife = z
  .number()
  .int()
  .min(MIN_HALF_LIFE)
  .max(MAX_HALF_LIFE)
  .nullable()
  .describe(
    "The half-life in minutes for an estimate of how much is in the owner now (300 is 5 h), 10 to 10,080; null clears it. Only the owner's own figure: never one you make up. Keeps the plan.",
  )
const ByPotency = z
  .boolean()
  .describe(
    "Its products' doses come from their potency (the share of a size in a mass unit that is the dose) rather than a dose given per size; keeps the plan.",
  )

/** How the cue before the usual hours comes (#514): a message, or a light cue then a message. */
export const CueLadder = z.enum(['message', 'cue'])
/** The nudge each ladder starts: a master's nudge has one ladder, so each choice is its own. */
export const CUE_NUDGES = { message: 'quit-that.before', cue: 'quit-that.beforeCue' } as const

export const Habit = z.object({
  id: z.string(),
  name: z.string(),
  aliases: z.array(z.string()),
  plan: PlanSettings,
  /** The owner's day the plan started. */
  planStart: Day,
  benefits: z.array(Benefit),
  freshAi: z.boolean(),
  /** The waking window pacing spreads uses across, in minutes after midnight in the owner's day. */
  wakeStart: MinuteOfDay,
  wakeEnd: MinuteOfDay,
  amountUnit: z.string().nullable(),
  presets: z.array(Preset),
  limitBy: LimitBy,
  /** One line of the easing summary in every check-in (#445). */
  easingLine: z.boolean().default(true),
  /** A cue before the habit's usual hours (#514); off until the owner switches it on. */
  cueBefore: z.boolean().default(false),
  /** How that cue comes: a message, or a breath of light and then the message. */
  cueLadder: CueLadder.default('message'),
  /** Its products' doses come from their potency (#1356). */
  byPotency: z.boolean().default(false),
  /** The owner's half-life for the "in you now" estimate (#1362), in minutes; null for none. */
  halfLifeMinutes: z.number().int().nullable().default(null),
})

/** One size of a product, in its size unit, with its dose in the habit's unit (#1356). */
export const ProductSize = z.object({
  size: z.number(),
  /** A name for it, such as "session". */
  name: z.string().nullable(),
  dose: z.number(),
  /** The dose is this size's own, not the product's dose per unit × the size. */
  ownDose: z.boolean(),
})

/**
 * What a habit is had as (#1356): a product with its sizes, each with its dose in the habit's
 * unit, given directly or from its potency. Never a source's title or link here, nor effects text
 * that came from one: only the alerts and the screens show those.
 */
export const Product = z.object({
  id: z.number().int(),
  habitId: z.string(),
  name: z.string(),
  aliases: z.array(z.string()),
  /** What its sizes are given in: a mass, a volume or a count such as "piece". */
  sizeUnit: z.string(),
  /** The dose in the habit's unit per one size unit. */
  concentration: z.number(),
  /** The share of a size that is the dose, in percent; null for a dose given directly. */
  potencyPercent: z.number().nullable(),
  /** The sizes the owner OK'd, the default first. */
  sizes: z.array(ProductSize),
  /** Who the dose or potency came from: the owner, or a source looked up. */
  basis: z.enum(['owner', 'sourced']),
  /** The owner's own words on its effects; null when none, or when they came from a source. */
  effects: z.string().nullable(),
  /** Uses of it over the last PRODUCT_USE_DAYS days, today included. */
  uses30: Count,
  /** Its last use, ever. */
  lastAt: At.nullable(),
})

const ProductRef = z
  .string()
  .min(1)
  .max(64)
  .describe('The product: its name, one of its aliases, or its id.')
const ProductAliases = z
  .array(z.string().min(1).max(40))
  .max(MAX_ALIASES)
  .describe('Other names the owner calls it by.')
const SizeUnit = z
  .string()
  .min(1)
  .max(20)
  .describe(
    'What its sizes are given in: a mass ("mg", "g"), a volume ("ml") or a count ("piece").',
  )
const DoseValue = z.number().gt(0).max(100_000)
const SizeInput = z.object({
  size: z.number().gt(0).max(100_000).describe("How much, in the product's size unit."),
  name: z
    .string()
    .min(1)
    .max(30)
    .nullable()
    .optional()
    .describe('A name for this size, such as "session"; none when left out.'),
  dose: DoseValue.nullable()
    .optional()
    .describe(
      "This size's own dose in the habit's unit, only when it isn't the product's dose per unit times the size.",
    ),
})
const Sizes = z
  .array(SizeInput)
  .min(1)
  .max(MAX_SIZES)
  .describe('The sizes it comes in, sizes and names unique, the default first.')
const ProductDose = DoseValue.describe(
  "The dose of its default size, in the habit's unit: the owner's own figure.",
)
const Potency = z
  .number()
  .gt(0)
  .max(100)
  .describe(
    "Instead of a dose: the share of a size that is the dose, in percent (78 for 78 %), for a product sized in a mass unit when the habit's unit is a mass too.",
  )

export const PlanState = z.object({
  /** tracking: a habit tracked only, with no limit (#1357). */
  phase: z.enum(['measuring', 'stepping', 'goal', 'tracking']),
  /** Today's limit; null while measuring or tracking. */
  limit: Count.nullable(),
  /** Day n of the baseline week, while measuring. */
  measuringDay: z.number().int().min(1).nullable(),
  /** When the limit next drops (while measuring: when the plan starts); null at the goal. */
  nextStepOn: Day.nullable(),
  /** The limit from then, unless the step is held; null at the goal or while measuring. */
  nextLimit: Count.nullable(),
  /** The last step was held: the limit was passed on too many days. */
  held: z.boolean(),
})

/**
 * How to stay on the plan's downward trend today: the waking time left spread over the uses left
 * under today's limit.
 */
export const Pacing = z.object({
  /** ahead: wait a while to be on pace; on-pace: one now keeps the pace; past-limit: one goes over. */
  state: z.enum(['ahead', 'on-pace', 'past-limit']),
  /** Minutes until one now would be on pace: 0 when on pace, null past the limit. */
  onPaceInMinutes: Count.nullable(),
  /** The gap that spreads the uses left across the waking time left; null past the limit. */
  targetGapMinutes: Count.nullable(),
  /** Uses left under today's limit. */
  usesLeft: Count,
  /** Minutes left in today's waking window. */
  wakingMinutesLeft: Count,
  /** One line with the numbers behind it. */
  reason: z.string(),
})

/** How much a researched finding can be relied on. */
export const Strength = z.enum(['strong', 'moderate', 'weak'])
export const EvidenceStatus = z.enum(['proposed', 'approved', 'rejected'])
export const EvidenceSource = z.object({
  title: z.string(),
  year: z.number().int(),
  url: z.string(),
})

/** A researched finding for a habit (#444): a proposal until the owner approves or rejects it. */
export const EvidenceItem = z.object({
  id: z.number().int(),
  habitId: z.string(),
  claim: z.string(),
  /** The window it holds for, in minutes after the last use: from inclusive, to exclusive. */
  fromMinutes: Count,
  toMinutes: Count,
  kind: z.enum(['mental', 'physical']),
  /** A benefit of waiting, or how long cravings or the body's response take to ease. */
  topic: z.enum(['benefit', 'recovery']),
  strength: Strength,
  source: EvidenceSource,
  status: EvidenceStatus,
  createdAt: At,
  reviewedAt: At.nullable(),
})

/** The approved benefit the check-in shows for the time since the last use. */
const PICKED = { id: true, claim: true, kind: true, strength: true, source: true } as const
export const EvidencePick = EvidenceItem.pick(PICKED).extend({
  /** Minutes until it applies: 0 when it already does. */
  inMinutes: Count,
})

/** How many owner's days of history the easing summary needs before it says a state. */
export const EASING_MIN_DAYS = 10

/**
 * Whether the habit's pull is easing (#445), from the owner's own data with no AI: this week (the
 * 7 × 24 h before now) against last week (the 7 × 24 h before that), and where the time since the
 * last use sits on an approved recovery finding's range.
 */
const RANGE = {
  claim: true,
  fromMinutes: true,
  toMinutes: true,
  strength: true,
  source: true,
} as const
export const Easing = z.object({
  /** too-early: under 10 days of history; else easing, holding (mixed or flat) or not-yet. */
  state: z.enum(['too-early', 'easing', 'holding', 'not-yet']),
  /** The median minutes between uses inside each week; null under 2 gaps. */
  medianGapThisWeek: Count.nullable(),
  medianGapLastWeek: Count.nullable(),
  /** The daily averages the verdict reads (`avg7`, `prevAvg7`). */
  avgThisWeek: z.number().nullable(),
  avgLastWeek: z.number().nullable(),
  /** The longest gap this week, the one still open since the last use included. */
  longestGapThisWeek: Count.nullable(),
  /** Owner's days since the habit was added, today included. */
  historyDays: z.number().int().min(1),
  /** An approved recovery finding's range, as the item states it, and where the owner is on it. */
  recovery: EvidenceItem.pick(RANGE)
    .extend({ where: z.enum(['before', 'inside', 'past']) }) // the minutes since the last use
    .nullable(),
})

/** A line from the owner's own numbers (#446), with no AI; `id` names its template. */
export const Inspiration = z.object({ id: z.string(), text: z.string() })

export const Status = z.object({
  habitId: z.string(),
  name: z.string(),
  today: Day,
  /** Uses today. */
  count: Count,
  /** Urges waited out today. */
  waited: Count,
  plan: PlanState,
  lastAt: At.nullable(),
  minutesSinceLast: Count.nullable(),
  /** The median time between uses over the last 7 days. */
  usualGapMinutes: Count.nullable(),
  /** Uses yesterday, up to this time of day. */
  sameTimeYesterday: Count,
  /** Daily average over the 7 days before today, and the 7 before those (null with too few days). */
  avg7: z.number().nullable(),
  prevAvg7: z.number().nullable(),
  /** The dose totals' average over the days `avg7` counts (#1366); null with no unit or too few. */
  avg7Amount: z.number().nullable().default(null),
  /** None for a habit tracked only (#1357): its reason says so. */
  verdict: Verdict.nullable(),
  /** One line with the numbers behind the verdict, or what a habit tracked only counts. */
  reason: z.string(),
  /** How long to wait to stay on pace today; null while measuring or tracking. */
  pacing: Pacing.nullable(),
  /** Today's total in the habit's unit; equal to `count` when the limit counts uses. */
  total: z.number().min(0),
  /**
   * Today's dose total in the habit's unit, whatever the limit counts (#1358): each use's amount,
   * else the default product's default dose. Null for a habit with no unit.
   */
  amount: z.number().min(0).nullable().default(null),
  /**
   * About how much is in the owner now, in the habit's unit, rounded (#1362): an estimate from the
   * owner's half-life. Null with no half-life or no unit.
   */
  inYou: z.number().min(0).nullable().default(null),
  limitBy: LimitBy,
  amountUnit: z.string().nullable(),
  benefits: z.object({
    /** Already earned since the last use: the latest ones. */
    earned: z.array(Benefit),
    /** Next, with the minutes still to wait. */
    ahead: z.array(Benefit.extend({ inMinutes: Count })),
  }),
  /** The approved research for the time since the last use; null shows the benefits instead. */
  evidence: EvidencePick.nullable().default(null),
  /** Whether the pull is easing (#445); the server always sets it. */
  easing: Easing.nullable().default(null),
  /** With no research to show, a line from the owner's numbers; null shows the benefits instead. */
  inspiration: Inspiration.nullable().default(null),
})

export const CheckIn = Status.extend({
  /** Pass it to quit-that.log, so the decision is logged once. */
  checkInId: z.string(),
  freshAi: z.boolean(),
})

/** An entry still inside its undo window, as quit-that.undo takes it (#1166). */
export const Undoable = z.object({ entryId: z.number().int(), kind: Kind, at: At })

/** The most entries a habit's "undoable" list holds: the newest. */
export const MAX_UNDOABLE = 5

/** Where a dose waiting for the owner's OK stands (#1360). */
export const LookupStatus = z.enum([
  'queued',
  'running',
  'found',
  'failed',
  'logged',
  'cancelled',
  'expired',
])

/** A dose that waits for the owner's OK, as quit-that.habits lists it: never a source. */
export const Waiting = z.object({
  id: z.number().int(),
  /** The product's name as the owner said it. */
  product: z.string(),
  size: z.number().nullable(),
  sizeUnit: z.string().nullable(),
  uses: z.number().int(),
  /** The dose of one, in the habit's unit, once there is a figure; null before. */
  dose: z.number().nullable(),
  status: LookupStatus,
})

export const habits = defineAction({
  name: 'quit-that.habits',
  description:
    "Quit That widget (habits the owner is quitting or cutting down on, each with a step-down daily limit or tracked only): every habit with today's count, dose total (amount, in its unit) and limit, the last use, a verdict (measuring, moderation, cutting down or excessive; none for a habit tracked only, whose reason says so), whether its pull is easing, the entries quit-that.undo can still take back, the doses that wait for the owner's OK (lookups, for quit-that.settleDose) and, for a habit with a half-life the owner set, about how much is in them now (inYou: when asked, say it is an estimate from that half-life). Use for questions about these habits.",
  input: z.object({}),
  output: z.object({
    today: Day,
    habits: z.array(
      Status.omit({ benefits: true, evidence: true, inspiration: true }).extend({
        aliases: z.array(z.string()),
        // No research text for the assistant: only the doors quote it.
        easing: Easing.omit({ recovery: true }).nullable().default(null),
        /** Entries logged in the last UNDO_MINUTES minutes, newest first (#1166). */
        undoable: z.array(Undoable).max(MAX_UNDOABLE).default([]),
        /** Doses that wait for the owner's OK (#1360), oldest first; never a source. */
        lookups: z.array(Waiting).default([]),
      }),
    ),
  }),
})

export const checkIn = defineAction({
  name: 'quit-that.checkIn',
  description:
    "Quit That: the check-in the owner does before having one: today's count and limit, the last use, the verdict and the benefits of waiting longer. Logs nothing: log the decision with quit-that.log.",
  input: z.object({ habit: HabitRef }),
  output: CheckIn,
})

export const LogResult = z.object({
  entryId: z.number().int(),
  habitId: z.string(),
  kind: Kind,
  at: At,
  /** This check-in's decision was logged before; nothing changed. */
  alreadyLogged: z.boolean(),
  count: Count,
  waited: Count,
  limit: Count.nullable(),
  /** None for a habit tracked only (#1357). */
  verdict: Verdict.nullable(),
  /** Today's total in the habit's unit; equal to `count` when the limit counts uses. */
  total: z.number().min(0),
  /** Today's dose total in the habit's unit (#1358); null with no unit. */
  amount: z.number().min(0).nullable().default(null),
})

export const log = defineAction({
  name: 'quit-that.log',
  label: 'Log one or an urge waited out',
  description:
    'Quit That: record that the owner had one ("had") or waited out an urge ("waited"), now or earlier today. Each call records one more: a reported use or urge waited out is a new entry even when today already has some, so log it without asking; ask only when the words say it may be one already logged ("that one I told you about"). Returns how many that makes today, against the limit.',
  input: z.object({
    habit: HabitRef,
    kind: Kind.default('had').describe('"had" for a use, "waited" for an urge waited out.'),
    at: At.optional().describe(
      `When it happened (UTC ISO time), if not now; at most ${String(MAX_BACKDATE_DAYS)} days ago.`,
    ),
    checkInId: z
      .string()
      .min(1)
      .max(32)
      .optional()
      .describe('The check-in this answers, so the same decision is never logged twice.'),
    amount: Amount.optional().describe("How much, in the habit's unit (a use only)."),
    method: PresetName.optional().describe(
      "One of the habit's products (or presets), by name or alias; without an amount it logs the dose of its default size.",
    ),
  }),
  output: LogResult,
  mutates: true,
})

export const history = defineAction({
  name: 'quit-that.history',
  description:
    "Quit That: uses, urges waited out, the limit and the dose total in the habit's unit for each day of a range (default the last 14 days), for one habit or all of them. Use for questions about progress over time.",
  input: z.object({
    habit: HabitRef.optional().describe('One habit (name, alias or id); all habits when left out.'),
    from: Day.optional().describe('First day, inclusive (YYYY-MM-DD).'),
    to: Day.optional().describe('Last day, inclusive (YYYY-MM-DD); default today.'),
  }),
  output: z.object({
    from: Day,
    to: Day,
    habits: z.array(
      z.object({
        habitId: z.string(),
        name: z.string(),
        had: Count,
        waited: Count,
        /** The range's dose total in the habit's unit (#1358); null with no unit. */
        amount: z.number().min(0).nullable().default(null),
        days: z.array(
          z.object({
            day: Day,
            had: Count,
            waited: Count,
            limit: Count.nullable(),
            /** The day's total in the habit's unit; equal to `had` when the limit counts uses. */
            total: z.number().min(0),
            /** The day's dose total in the habit's unit (#1358); null with no unit. */
            amount: z.number().min(0).nullable().default(null),
          }),
        ),
      }),
    ),
  }),
})

/** The ranges quit-that.series gives, in days. */
export const SERIES_RANGES = [30, 90] as const

/** A least-squares line through a range's 7-day averages, toward the plan's goal. */
const Trend = z.object({
  falling: z.boolean(),
  /** The average's change a day, negative when falling; null with under 7 averages. */
  perDay: z.number().nullable(),
  /** The plan's goal; null for a habit tracked only (#1357). */
  goal: Count.nullable(),
  /** The day the line reaches the goal at this rate, within a year; null when not falling. */
  goalOn: Day.nullable(),
})

export const Series = z.object({
  habitId: z.string(),
  /** The last 30 or 90 owner's days, oldest first, today last. */
  days: z.array(
    z.object({
      day: Day,
      /** Uses, urges waited out and the 7-day average: null (empty) before the habit was added. */
      had: Count.nullable(),
      waited: Count.nullable(),
      limit: Count.nullable(),
      /** The day's total: the amount when the limit counts it (#443), else the uses; null when empty. */
      total: z.number().min(0).nullable(),
      /** The mean of `total` over this day and the 6 before it; null with under 3 such days. */
      avg7: z.number().nullable(),
      /** The day's dose total in the habit's unit (#1358); null when empty or with no unit. */
      amount: z.number().min(0).nullable().default(null),
      /** The mean of `amount` over this day and the 6 before it, as `avg7` is of `total`. */
      avg7Amount: z.number().nullable().default(null),
    }),
  ),
  /**
   * Uses and the dose total of each product over the range's days (#1358), largest first: the
   * entries logged with a product, archived ones too.
   */
  products: z
    .array(
      z.object({
        productId: z.number().int(),
        name: z.string(),
        uses: Count,
        amount: z.number().min(0),
      }),
    )
    .default([]),
  /** A least-squares line through the range's 7-day averages, toward the plan's goal. */
  trend: Trend,
  /**
   * The same line through the days' `avg7Amount`, in the habit's unit, for a habit with a unit
   * whatever its limit counts (#1366); its goal only when the limit counts the amount under a
   * plan. Null with no unit.
   */
  amountTrend: Trend.nullable().default(null),
  /** Uses and urges waited out per hour of the owner's day (0–23), over the range. */
  hours: z.object({ had: z.array(Count).length(24), waited: z.array(Count).length(24) }),
})

export const series = defineAction({
  name: 'quit-that.series',
  description:
    "Quit That: one habit's last 30 or 90 days for the widget's graphs: each day's uses, waits, limit and 7-day average, the trend toward the goal, and uses and waits per hour of the day.",
  input: z.object({
    habit: HabitRef,
    days: z
      .union([z.literal(SERIES_RANGES[0]), z.literal(SERIES_RANGES[1])])
      .describe('How many days, ending today: 30 or 90.'),
  }),
  output: Series,
  tool: false,
})

export const addHabit = defineAction({
  name: 'quit-that.addHabit',
  label: 'Start tracking a habit',
  description:
    'Quit That: start tracking a habit to quit or cut down on. By default its plan measures a baseline week, then drops the daily limit by 1 every 7 days down to 0. A habit can be tracked only, with no limit, verdict or pacing (plan: { mode: "track" }); a limit is added later with a plan (mode "step-down" and a start limit, or a measured week). A substance counted in a dose is set up by asking the owner: a habit with that dose unit (amountUnit, such as "mg"), tracked only or with a limit (limitBy "amount" counts the dose), and byPotency when its products are sold by potency; its products come as they are logged (quit-that.logDose). Its benefits list is drafted in the widget.',
  input: z
    .object({
      name: Name.describe("The habit's name, as the owner says it."),
      aliases: Aliases.optional(),
      plan: PlanPatch.optional().describe('Any part of the plan; the rest is default.'),
      wakeStart: WakeStart.optional(),
      wakeEnd: WakeEnd.optional(),
      amountUnit: AmountUnit.optional(),
      presets: Presets.optional(),
      limitBy: LimitBySetting.optional(),
      byPotency: ByPotency.optional(),
      halfLifeMinutes: HalfLife.optional(),
    })
    .refine(windowInOrder, WINDOW_ORDER),
  output: Habit,
  mutates: true,
})

export const updateHabit = defineAction({
  name: 'quit-that.updateHabit',
  label: 'Change a habit',
  description:
    'Quit That: rename a habit, change its aliases, switch its fresh AI take or its easing line on every check-in, change its plan, change the waking day its pacing spreads uses across, or set its amount unit, presets and what the limit counts, or switch the cue before its usual hours. A habit can be tracked only (plan: { mode: "track" }), with no limit; a limit is added later with a plan (mode "step-down" and a start limit, or startLimit null to measure a week first). A plan change, or a change of what the limit counts, restarts the plan from today; the history stays. The waking day, the unit, the presets, the easing line and the cue keep the plan.',
  input: z
    .object({
      habit: HabitRef,
      name: Name.optional().describe('A new name.'),
      aliases: Aliases.optional(),
      plan: PlanPatch.optional().describe(
        'The parts of the plan to change; the plan restarts from today.',
      ),
      freshAi: z
        .boolean()
        .optional()
        .describe('A fresh AI take on every check-in (costs a little AI).'),
      wakeStart: WakeStart.optional(),
      wakeEnd: WakeEnd.optional(),
      amountUnit: AmountUnit.optional(),
      presets: Presets.optional(),
      limitBy: LimitBySetting.optional().describe(
        'What the daily limit counts; a change restarts the plan from today.',
      ),
      easingLine: z
        .boolean()
        .optional()
        .describe('The easing line in every check-in; keeps the plan.'),
      cueBefore: z
        .boolean()
        .optional()
        .describe(
          "A cue a quarter of an hour before the habit's usual hours; also needs the nudge on.",
        ),
      cueLadder: CueLadder.optional().describe(
        'How the cue comes: "message", or "cue" (a breath of light, then the message).',
      ),
      byPotency: ByPotency.optional(),
      halfLifeMinutes: HalfLife.optional(),
    })
    .refine(windowInOrder, WINDOW_ORDER),
  output: Habit,
  mutates: true,
})

export const products = defineAction({
  name: 'quit-that.products',
  description:
    "Quit That: one habit's products (what it is had as), in the owner's order, the first the default: each with its sizes and each size's dose in the habit's unit, its potency when its doses come from one, the owner's own notes on its effects, its uses in the last 30 days and its last use. Use for questions about a habit's products or doses.",
  input: z.object({ habit: HabitRef }),
  output: z.object({
    habitId: z.string(),
    /** The unit every dose is in; null for none. */
    amountUnit: z.string().nullable(),
    byPotency: z.boolean(),
    products: z.array(Product),
  }),
})

export const addProduct = defineAction({
  name: 'quit-that.addProduct',
  label: 'Add a product',
  description:
    'Quit That: adds a product a habit is had as, with the owner\'s own figures: the dose of its default size in the habit\'s unit (500 ml at 160 mg is sizeUnit "ml", sizes [{ size: 500 }], dose 160), or its potency for a product sized in a mass unit when the habit\'s unit is a mass too (78 % with a size of 0.1 g named "session"). Never a figure from your own knowledge: without the owner\'s, ask. Names are unique across habits and products.',
  input: z.object({
    habit: HabitRef,
    name: Name.describe("The product's name, as the owner says it."),
    aliases: ProductAliases.optional(),
    sizeUnit: SizeUnit,
    sizes: Sizes.optional().describe(
      'The sizes it comes in, sizes and names unique, the default first; one of 1 when left out.',
    ),
    dose: ProductDose.optional(),
    potencyPercent: Potency.optional(),
    effects: z
      .string()
      .max(MAX_EFFECTS)
      .optional()
      .describe("The owner's own words on its effects, if they gave any."),
  }),
  output: Product,
  mutates: true,
})

export const updateProduct = defineAction({
  name: 'quit-that.updateProduct',
  label: 'Change a product',
  description:
    "Quit That: renames a product, changes its aliases, its sizes, its dose or potency (the owner's own figures), its notes on effects or its place in the habit's list. A new dose leaves earlier uses at the dose they were logged at (the product changed), unless fixPast says it corrects a mistake.",
  input: z.object({
    product: ProductRef,
    name: Name.optional().describe('A new name.'),
    aliases: ProductAliases.optional(),
    sizes: Sizes.optional().describe(
      'Its sizes from now on, sizes and names unique, the default first.',
    ),
    dose: ProductDose.optional(),
    potencyPercent: Potency.optional(),
    effects: z
      .string()
      .max(MAX_EFFECTS)
      .nullable()
      .optional()
      .describe("The owner's own words on its effects; null clears them."),
    sort: z
      .number()
      .int()
      .min(0)
      .max(MAX_PRODUCTS - 1)
      .optional()
      .describe("Its place in the habit's list, from 0; 0 makes it the default."),
    fixPast: z
      .boolean()
      .optional()
      .describe(
        'true when the new dose or potency corrects a mistake: earlier uses logged at a size are refigured with it.',
      ),
  }),
  output: Product,
  mutates: true,
})

/** How many of a product one log may hold ("two of them" is 2). */
export const MAX_USES = 10
/** How long a dose waits for the owner's OK before it expires. */
export const LOOKUP_EXPIRES_HOURS = 24

const DoseSize = z
  .union([z.number().gt(0).max(100_000), z.string().min(1).max(30)])
  .describe(
    'The size had: a number, or text that is a number with its unit ("12", "12 oz", "0.5 g"), in the product\'s size unit (convert other units first); only text that isn\'t a number is one of its sizes\' names ("session"). Its default size when left out.',
  )
const Uses = z
  .number()
  .int()
  .min(1)
  .max(MAX_USES)
  .describe('How many were had: "two of them" is 2; 1 when left out.')

/** What the day stands at after a log, as logDose and settleDose answer it. */
const DayAfter = {
  habitId: z.string(),
  /** Uses today, the dose total in the habit's unit, what the limit counts, and the limit. */
  count: Count,
  amount: z.number().min(0).nullable(),
  total: z.number().min(0),
  limit: Count.nullable(),
  verdict: Verdict.nullable(),
}

export const DoseLogged = z.object({
  status: z.literal('logged'),
  ...DayAfter,
  productId: z.number().int(),
  product: z.string(),
  size: z.number(),
  sizeUnit: z.string(),
  sizeName: z.string().nullable(),
  /** The dose of one, in the habit's unit. */
  dose: z.number(),
  uses: z.number().int(),
  /** One entry a use, as quit-that.undo takes them. */
  entryIds: z.array(z.number().int()),
  at: At,
})
export const DoseConfirm = z.object({
  status: z.literal('confirm'),
  habitId: z.string(),
  /** The waiting dose, as quit-that.settleDose takes it. */
  lookupId: z.number().int(),
  product: z.string(),
  size: z.number(),
  sizeUnit: z.string(),
  /**
   * The dose of one, scaled from a known size, or the figure already found for this product
   * (`scaledFrom` null); nothing is logged until the owner's OK.
   */
  dose: z.number(),
  scaledFrom: z.number().nullable(),
  uses: z.number().int(),
})
export const DoseLooking = z.object({
  status: z.literal('looking'),
  habitId: z.string(),
  lookupId: z.number().int(),
  product: z.string(),
  size: z.number().nullable(),
  sizeUnit: z.string().nullable(),
  uses: z.number().int(),
})

export const logDose = defineAction({
  name: 'quit-that.logDose',
  label: 'Log a product',
  description:
    'Quit That, for a habit with a dose unit: logs what the owner had as a product, by name, with its size and how many ("Product A, 500 ml", "two of them"). Never a dose from your own knowledge. It answers one of three: "logged" (a known product and size, logged at once): say "Logged <product> <size>: <dose>. Today: <count> · <amount>"; "confirm" (a known product in a new size): give the scaled figure and say it waits for their OK; "looking" (a product not yet known, looked up on the web): say "Looking it up", and that it waits for their OK. Nothing is logged for "confirm" or "looking" until the owner answers (quit-that.settleDose).',
  input: z.object({
    product: ProductRef,
    habit: HabitRef.optional().describe(
      'The habit it counts toward; needed for a product not yet known.',
    ),
    size: DoseSize.optional(),
    sizeUnit: z
      .string()
      .min(1)
      .max(20)
      .optional()
      .describe(
        'The unit of a numeric size for a product not yet known, such as "ml"; a known product uses its own.',
      ),
    uses: Uses.optional(),
    at: At.optional().describe(
      `When it was had (UTC ISO time), if not now; at most ${String(MAX_BACKDATE_DAYS)} days ago.`,
    ),
  }),
  output: z.discriminatedUnion('status', [DoseLogged, DoseConfirm, DoseLooking]),
  mutates: true,
})

export const SettleResult = z.object({
  ...DayAfter,
  lookupId: z.number().int(),
  /** What the answer did: logged, cancelled, looking it up again, or nothing (answered before). */
  outcome: z.enum(['logged', 'cancelled', 'looking', 'unchanged']),
  /** One sentence on it. */
  message: z.string(),
  product: z.string(),
  size: z.number().nullable(),
  sizeUnit: z.string().nullable(),
  dose: z.number().nullable(),
  entryIds: z.array(z.number().int()),
})

export const settleDose = defineAction({
  name: 'quit-that.settleDose',
  label: 'Answer a waiting dose',
  description:
    'Quit That: answers a dose that waits for the owner\'s OK (from quit-that.logDose or the lookups in quit-that.habits): "log" logs it once, with the figure found or the owner\'s own figure; "cancel" logs nothing; "again" looks a failed one up again, when the owner asks. For the owner\'s typed "yes", "no" or figure after a confirm message; a figure is only ever the owner\'s.',
  input: z.object({
    lookup: z
      .number()
      .int()
      .min(1)
      .describe('The waiting dose, by its id (quit-that.logDose or quit-that.habits).'),
    answer: z
      .enum(['log', 'cancel', 'again'])
      .describe('"log" to log it, "cancel" to log nothing, "again" to look a failed one up again.'),
    dose: DoseValue.optional().describe(
      "The owner's own dose for one, in the habit's unit, instead of the figure found.",
    ),
    potencyPercent: Potency.optional(),
    size: z
      .union([z.number().gt(0).max(100_000), z.string().min(1).max(30)])
      .optional()
      .describe(
        'The size had, when the waiting dose has none: a number, or text that is a number with its unit ("12", "12 oz"), in the product\'s size unit.',
      ),
  }),
  output: SettleResult,
  mutates: true,
})

/**
 * A product as a habit's settings list it (#1359): everything `Product` has, the effects whoever
 * wrote them, and the source's title, year and link. Not a Claude tool's shape: only the screens
 * show a source or a looked-up text.
 */
export const CatalogProduct = Product.omit({ effects: true }).extend({
  /** Its notes on effects, and who wrote them: the owner, or a source looked up. */
  effects: z.string().nullable(),
  effectsBy: z.enum(['owner', 'sourced']).nullable(),
  /** Where a sourced figure came from; null for the owner's own. The link is https. */
  source: z
    .object({ title: z.string().nullable(), year: z.number().int().nullable(), url: z.string() })
    .nullable(),
  /** The owner's order, from 0 among its habit's products. */
  sort: z.number().int(),
  /** When it was archived; null while it is offered. */
  archivedAt: At.nullable(),
})

export const catalog = defineAction({
  name: 'quit-that.catalog',
  description:
    "Quit That: one habit's products for its settings, active ones in the owner's order then archived ones: sizes with each size's dose and whether it is the size's own or scaled, potency, effects and who wrote them, basis and source.",
  input: z.object({ habit: HabitRef }),
  output: z.object({
    habitId: z.string(),
    amountUnit: z.string().nullable(),
    byPotency: z.boolean(),
    products: z.array(CatalogProduct),
  }),
  tool: false,
})

export const restoreProduct = defineAction({
  name: 'quit-that.restoreProduct',
  label: 'Restore a product',
  description:
    'Quit That: offers an archived product again, under its name, in its place in the order.',
  input: z.object({
    product: z
      .string()
      .min(1)
      .max(64)
      .describe('The archived product: its id, or its name or alias.'),
  }),
  output: CatalogProduct,
  mutates: true,
  tool: false,
})

export const archiveProduct = defineAction({
  name: 'quit-that.archiveProduct',
  label: 'Remove a product',
  risk: 'delete',
  description: 'Quit That: stops offering a product. Uses logged with it keep their dose and name.',
  input: z.object({ product: ProductRef }),
  output: z.object({ productId: z.number().int() }),
  mutates: true,
  tool: false,
})

export const archiveHabit = defineAction({
  name: 'quit-that.archiveHabit',
  risk: 'delete',
  description: 'Quit That: stop tracking a habit. Its history stays in the database.',
  input: z.object({ habit: HabitRef }),
  output: z.object({ habitId: z.string() }),
  mutates: true,
  tool: false,
})

export const setBenefits = defineAction({
  name: 'quit-that.setBenefits',
  description: "Quit That: replace a habit's list of benefits of waiting.",
  input: z.object({ habit: HabitRef, benefits: z.array(Benefit).max(MAX_BENEFITS) }),
  output: Habit,
  mutates: true,
  tool: false,
})

export const draftBenefits = defineAction({
  name: 'quit-that.draftBenefits',
  description: "Quit That: has Claude draft a habit's benefits of waiting, replacing its list.",
  input: z.object({ habit: HabitRef }),
  output: Habit,
  mutates: true,
  tool: false,
  timeoutMs: 90_000,
})

/** The most items one research file may hold. */
export const MAX_EVIDENCE_ITEMS = 100

export const importEvidence = defineAction({
  name: 'quit-that.importEvidence',
  description:
    "Quit That: stores a research file's items for a habit as proposals for the owner to review. Items already there (the same claim and link) are skipped; items without a full https source are refused.",
  input: z.object({
    habit: HabitRef,
    items: z
      .array(z.unknown())
      .min(1)
      .max(MAX_EVIDENCE_ITEMS)
      .describe('The research file\'s "items", each checked on its own.'),
  }),
  output: z.object({
    added: Count,
    skipped: Count,
    /** Each refused item's place in `items` (from 0) and why. */
    refused: z.array(z.object({ index: Count, reason: z.string() })),
  }),
  mutates: true,
  tool: false,
})

export const reviewEvidence = defineAction({
  name: 'quit-that.reviewEvidence',
  description: 'Quit That: approves or rejects a researched item. Only approved ones are used.',
  input: z.object({ id: z.number().int().min(1), status: z.enum(['approved', 'rejected']) }),
  output: EvidenceItem,
  mutates: true,
  tool: false,
})

export const evidence = defineAction({
  name: 'quit-that.evidence',
  description: "Quit That: a habit's researched items, newest first, for the widget's review.",
  input: z.object({ habit: HabitRef, status: EvidenceStatus.optional() }),
  output: z.object({ habitId: z.string(), items: z.array(EvidenceItem) }),
  tool: false,
})

export const FreshTake = z.object({
  /** Claude's take, or null when it couldn't give one. */
  text: z.string().nullable(),
  /** Why there is no take (a cap reached, Claude down…), for the owner. */
  note: z.string().nullable(),
})

export const freshTake = defineAction({
  name: 'quit-that.freshTake',
  description: "Quit That: a fresh, short AI take on a check-in, from today's numbers.",
  input: z.object({ habit: HabitRef }),
  output: FreshTake,
  tool: false,
  timeoutMs: 30_000,
})

// A tool for Silas (#1166), so "oops, I logged that by mistake" takes the entry back in the same
// chat. It keeps risk 'delete': its may is the default for a write, and core never offers to make
// a risky action run without asking (#515).
export const undo = defineAction({
  name: 'quit-that.undo',
  label: 'Take back an entry',
  risk: 'delete',
  description: `Quit That: takes back one entry the owner says was logged by mistake or twice ("oops", "ignore that", a duplicate), within ${String(UNDO_MINUTES)} minutes of logging it. It needs that entry's entryId: from the quit-that.log result, else from the habit's "undoable" list in quit-that.habits (its entries logged in the last ${String(UNDO_MINUTES)} minutes, newest first). Never guess an id; with none listed there is nothing left to take back. Past ${String(UNDO_MINUTES)} minutes it answers that it's too late: say so plainly, since nothing in Quit That removes an older entry.`,
  input: z.object({
    entryId: z
      .number()
      .int()
      .min(1)
      .describe('The entry to take back, from quit-that.log or the "undoable" list.'),
  }),
  output: z.object({ undone: z.boolean(), message: z.string() }),
  mutates: true,
})

/** A product as the widget's check-in offers it (#1358): its default size and that size's dose. */
export const DashboardProduct = z.object({
  id: z.number().int(),
  name: z.string(),
  sizeUnit: z.string(),
  /** The default size, in the size unit, and its name. */
  size: z.number(),
  sizeName: z.string().nullable(),
  /** The default size's dose, in the habit's unit. */
  dose: z.number(),
  /** Uses of it over the last 30 days, today included. */
  uses30: Count,
})

/**
 * A dose that waits for the owner's OK, as the card shows it (#1365): the figure, where it came
 * from and why a lookup failed. The dashboard is no Claude tool, so its source stays off Silas's
 * side.
 */
export const DashboardWaiting = z.object({
  id: z.number().int(),
  /** The product's name as the owner said it. */
  product: z.string(),
  size: z.number().nullable(),
  sizeUnit: z.string().nullable(),
  sizeName: z.string().nullable(),
  /** When it was had, and how many. */
  at: At,
  uses: z.number().int(),
  /** The dose of one, in the habit's unit, once there is one; the potency found, if any. */
  dose: z.number().nullable(),
  potencyPercent: z.number().nullable(),
  /** The checked source: its site (the link's host) and its https link. */
  source: z.object({ site: z.string(), url: z.string() }).nullable(),
  /** queued or running while it is looked up, found with a figure, failed without one. */
  status: LookupStatus,
  /** Why it failed: not_found, bad_reply, caps, blocked or stopped. */
  reason: z.string().nullable(),
  /** A known product's new size, scaled from this size rather than looked up. */
  scaled: z.boolean(),
  scaledFrom: z.number().nullable(),
})

export const dashboard = defineAction({
  name: 'quit-that.dashboard',
  description: 'Everything the Quit That widget shows.',
  input: z.object({}),
  output: z.object({
    today: Day,
    habits: z.array(
      z.object({
        habit: Habit,
        status: Status.extend({
          /**
           * Ended days in a row, up to today, at or under each day's limit; 0 while measuring.
           * Days before the plan started don't count, so a new plan starts a new streak.
           */
          streakDays: Count,
        }),
        /** Uses on each of the last 14 days, oldest first, today last. */
        last14: z.array(Count),
        /** The dose total of each of those days (#1358); null for a habit with no unit. */
        last14Amount: z.array(z.number().min(0)).nullable().default(null),
        /** The usual hours a cue comes before (#514), earliest first; empty with too few entries. */
        usualHours: z.array(z.number().int().min(0).max(23)).default([]),
        /** The habit's products in the owner's order, each at its default size (#1358). */
        products: z.array(DashboardProduct).default([]),
        /** What waits for the owner's OK (#1365), oldest first. */
        waiting: z.array(DashboardWaiting).default([]),
      }),
    ),
    updatedAt: At,
  }),
  tool: false,
})

/** A habit's id, as the portal makes it: eight hex letters. */
const HabitId = z.string().regex(/^[0-9a-f]{8}$/)

/**
 * A button's check-in (#512): the check-in `/quit <habit>` sends, sent as the
 * `quit-that.checkInPrompt` alert with the same decision buttons, so an automation can start it.
 */
export const startCheckIn = defineAction({
  name: 'quit-that.startCheckIn',
  label: 'Start a check-in',
  description:
    "Sends one habit's check-in to the owner on Telegram, with the Having one and I'll wait buttons, as /quit does. For an automation (a button press).",
  input: z.object({ habit: HabitId.describe('The habit, by id (quit-that.habitChoices).') }),
  output: z.object({
    habitId: HabitId,
    /** What the alert did: "sent", or why nothing was sent ("cooldown", "off", "no-telegram"...). */
    status: z.enum(ALERT_STATUSES),
  }),
  mutates: true,
  tool: false,
})

/** The active habits as choices, for an automation's habit setting (#512). */
export const habitChoices = defineAction({
  name: 'quit-that.habitChoices',
  label: 'List the habits',
  description: "The owner's active habits as choices, for an automation's habit setting.",
  input: z.object({}),
  output: z.object({ choices: z.array(z.object({ id: HabitId, label: z.string() })).max(200) }),
  tool: false,
})

/**
 * A check (#1414, #1419): one habit's entries on the owner's today, as one flat answer a rule can
 * ask about now. Any id is taken: one that isn't an active habit answers `known: false`, never an
 * error, so a rule whose habit was archived reads as not known.
 */
export const todayCheck = defineAction({
  name: 'quit-that.today',
  label: 'A habit today',
  description:
    "Whether one habit (by id) has an entry on the owner's today, a use had or an urge waited out, and how many. A check an automation asks about now; never a name.",
  input: z.object({
    habit: z.string().max(64).describe('The habit, by id (quit-that.habitChoices).'),
  }),
  output: z.object({
    /** The id is an active habit's, as quit-that.habitChoices lists them. */
    known: z.boolean(),
    logged: z.boolean(),
    /** Uses had and urges waited out today; 0 for a habit not known. */
    entries: z.int().min(0),
  }),
  tool: false,
  check: true,
})

export const updated = defineEvent({
  topic: 'quit-that.updated',
  description: 'Sent when a habit or its entries change. Carries no names.',
  payload: z.object({ at: At, habitId: z.string().nullable() }),
})

export const checkedIn = defineEvent({
  topic: 'quit-that.checkedIn',
  description:
    'Sent when a check-in is opened for a habit (the widget, /quit or a button); it resolves the cue before the usual hours. Carries the habit id, never its name.',
  payload: z.object({ habitId: EventId, at: At }),
  retain: false,
})

export const logged = defineEvent({
  topic: 'quit-that.logged',
  description:
    "Sent when a decision is logged for a habit: had one, or waited out an urge. Carries the habit id, never its name, and the day's count against its limit: overLimit is true only on the use that takes the day past its limit. With a unit it carries the day's dose total (amount), and the product's id when it was had as one.",
  payload: z.object({
    habitId: EventId,
    /** The entry's id, as quit-that.undo takes it. */
    entryId: z.number().int(),
    kind: Kind,
    /** The owner's day it counts for. */
    day: Day,
    /** When it happened: earlier than now when it was logged after the fact. */
    at: At,
    /** The day's total after this entry, in what the limit counts (uses or the amount, #1067). */
    count: z.number().min(0),
    /** The day's limit under the habit's plan; null with none (a baseline day, or tracked only). */
    limit: z.number().min(0).nullable(),
    /** True only on the entry that took `count` past `limit`; never on an urge waited out. */
    overLimit: z.boolean(),
    /** The day's dose total after this entry, in the habit's unit (#1358); null with no unit. */
    amount: z.number().min(0).nullable(),
    /** The product the entry was had as, by id (never its name); null without one. */
    productId: z.number().int().nullable(),
  }),
  retain: false,
})

// ── The sober counter ───────────────────────────────────────────────────────────────────────
// A counter the owner starts with a sober date and resets when they use. Every streak between two
// resets is kept. The day after a reset it asks whether the owner is still not sober: "yes" moves
// the open streak's start to that moment, "no" confirms it (../sober.ts has the rules).

export const MAX_SOBER_COUNTERS = 6
/** A counter's name when the owner gives none. */
export const SOBER_DEFAULT_NAME = 'Sober'
/** The most streaks the board lists, the newest kept. */
export const MAX_SOBER_STREAKS = 400
/** How far back a sober date may be set, in years. */
export const MAX_SOBER_YEARS = 60

const SoberRef = z
  .string()
  .min(1)
  .max(64)
  .describe('The sober counter: its name or its id. Leave it out when there is only one.')

/** `sober` while it runs; after a reset `waiting` that day, then `asking` until answered. */
export const SoberStateName = z.enum(['sober', 'waiting', 'asking'])

const Minutes = z.number().int().min(0)

export const SoberStats = z.object({
  /** Streaks that ended in a reset. */
  resets: Count,
  /** The longest streak in minutes, the open one included, and whether that is the open one. */
  bestMinutes: Minutes,
  bestIsCurrent: z.boolean(),
  bestEndedMinutes: Minutes.nullable(),
  /** The mean and the median of the ended streaks; null before the first reset. */
  averageMinutes: Minutes.nullable(),
  medianMinutes: Minutes.nullable(),
  /** Every streak's minutes together, the open one to now. */
  totalMinutes: Minutes,
  /** The owner's days since the first sober date, and those with no reset and outside a lapse. */
  trackedDays: Count,
  soberDays: Count,
  resets30: Count,
  resets90: Count,
  /** The open streak's place among all by length: 1 is the longest. */
  rank: z.number().int().min(1),
  /** The last ended streaks' mean against the same number before them; null under two. */
  trend: z
    .object({ recentMinutes: Minutes, beforeMinutes: Minutes, count: z.number().int().min(1) })
    .nullable(),
  /** The mean days a lapse took, the reset's day counted; null before the first reset. */
  lapseDays: z.number().min(0).nullable(),
})

export const SoberCounter = z.object({
  id: z.string(),
  name: z.string(),
  state: SoberStateName,
  /** The open streak's start: the sober date, or after a reset the last moment known not sober. */
  since: At,
  sinceDay: Day,
  /** Whole minutes since `since`, when this was read. */
  minutes: Minutes,
  /** The last reset, and how long the streak it ended ran; null before the first. */
  lastResetAt: At.nullable(),
  lastStreakMinutes: Minutes.nullable(),
  /** quit-that.undoSoberReset can still take the last reset back. */
  undoable: z.boolean(),
  /** The next milestone, the minutes to it and when it comes. */
  next: z.object({
    days: z.number().int().min(1),
    label: z.string(),
    minutesLeft: Minutes,
    at: At,
  }),
  stats: SoberStats,
  /** Resets per weekday, Monday first, and per hour of the owner's day. */
  byWeekday: z.array(Count).length(7),
  byHour: z.array(Count).length(24),
  /** The patterns in plain sentences, most telling first; none before the first reset. */
  patterns: z.array(z.string()),
})

export const SoberStreak = z.object({
  id: z.string(),
  startedAt: At,
  startDay: Day,
  endedAt: At.nullable(),
  endDay: Day.nullable(),
  /** Whole minutes it ran, to now for the open one. */
  minutes: Minutes,
})

/** A change to a counter: how it stands after, and one plain line saying what happened. */
export const SoberResult = z.object({ counter: SoberCounter, message: z.string() })

export const sober = defineAction({
  name: 'quit-that.sober',
  description:
    'Quit That: the sober counters (how long the owner has been sober). For each: its state (sober, or after a reset waiting or asking whether they are still not sober), the sober date (since), the minutes since, the next milestone, the last reset, and its numbers over every streak kept: resets, the longest, the average and median streak, sober days of days tracked, resets by weekday and hour, and its patterns in sentences. Use for "how long have I been sober", "what is my longest streak", "when do I usually slip".',
  input: z.object({}),
  output: z.object({ today: Day, asOf: At, counters: z.array(SoberCounter) }),
})

export const soberBoard = defineAction({
  name: 'quit-that.soberBoard',
  description:
    "Quit That: everything the body and the console card draw for the sober counters: each counter as quit-that.sober gives it, with every streak's start, end and length, oldest first.",
  input: z.object({}),
  output: z.object({
    today: Day,
    asOf: At,
    counters: z.array(SoberCounter.extend({ streaks: z.array(SoberStreak) })),
  }),
  tool: false,
})

export const startSober = defineAction({
  name: 'quit-that.startSober',
  label: 'Start a sober counter',
  description: `Quit That: starts a new sober counter from a sober date, when the owner says they want to count sober time ("start a sober counter", "I have been sober since March 3"). At most ${String(MAX_SOBER_COUNTERS)} counters. For a counter that exists, change its date with quit-that.setSoberDate instead.`,
  input: z.object({
    name: Name.optional().describe(
      `What the counter is called, such as what it counts; "${SOBER_DEFAULT_NAME}" when left out.`,
    ),
    at: At.optional().describe(
      'The sober date and time (UTC ISO), if not now; never in the future.',
    ),
  }),
  output: SoberResult,
  mutates: true,
})

export const setSoberDate = defineAction({
  name: 'quit-that.setSoberDate',
  label: 'Set the sober date',
  description:
    "Quit That: moves a sober counter's sober date (the start of its running streak) to the date and time the owner gives, and confirms it. It must be after the counter's last reset and not in the future. Read the counters first with quit-that.sober.",
  input: z.object({
    counter: SoberRef.optional(),
    at: At.describe('The new sober date and time (UTC ISO).'),
  }),
  output: SoberResult,
  mutates: true,
})

export const resetSober = defineAction({
  name: 'quit-that.resetSober',
  label: 'Reset a sober counter',
  description:
    "Quit That: resets a sober counter when the owner says they used, slipped or relapsed. It ends the running streak, keeps it in the history and starts the count again from that moment; the next day the owner is asked whether they are still not sober. Only on the owner's plain word that they are no longer sober: never guess it from a logged use.",
  input: z.object({
    counter: SoberRef.optional(),
    at: At.optional().describe(
      'When the owner stopped being sober (UTC ISO), if not now: after the sober date, never in the future.',
    ),
  }),
  output: SoberResult,
  mutates: true,
  // It ends a streak, or takes one back: never offered to run without asking (#515).
  risk: 'delete',
})

export const answerSober = defineAction({
  name: 'quit-that.answerSober',
  label: 'Answer the sober check',
  description:
    'Quit That: answers the question a sober counter asks after a reset, "Still not sober?". sober: false when the owner says yes, they are still not sober (the count starts again from now, and it asks again tomorrow); sober: true when they say no, they are sober again (the count keeps running from the reset). Only while a counter is waiting or asking (quit-that.sober).',
  input: z.object({
    counter: SoberRef.optional(),
    sober: z
      .boolean()
      .describe('true: sober again ("no, I am sober"). false: still not sober ("yes").'),
  }),
  output: SoberResult,
  mutates: true,
})

export const undoSoberReset = defineAction({
  name: 'quit-that.undoSoberReset',
  label: 'Take back a sober reset',
  description:
    'Quit That: takes back the last reset of a sober counter when the owner says it was a mistake ("I pressed reset by accident"): the streak it ended runs again as if never reset. Only while that reset is not answered yet (undoable in quit-that.sober); later it answers that it is too late.',
  input: z.object({ counter: SoberRef.optional() }),
  output: SoberResult,
  mutates: true,
  // It ends a streak, or takes one back: never offered to run without asking (#515).
  risk: 'delete',
})

export const renameSober = defineAction({
  name: 'quit-that.renameSober',
  description: 'Quit That: gives a sober counter another name. Its streaks stay as they are.',
  input: z.object({ counter: SoberRef, name: Name.describe("The counter's new name.") }),
  output: SoberResult,
  mutates: true,
  tool: false,
})

export const archiveSober = defineAction({
  name: 'quit-that.archiveSober',
  label: 'Remove a sober counter',
  risk: 'delete',
  description: 'Quit That: stops showing a sober counter. Its streaks stay in the database.',
  input: z.object({ counter: SoberRef }),
  output: z.object({ counterId: z.string() }),
  mutates: true,
  tool: false,
})

export const soberReset = defineEvent({
  topic: 'quit-that.soberReset',
  description:
    "Sent when a sober counter is reset: a confirmed, running streak ended. Carries the counter's id, never its name, when it was, the owner's day, and the whole days the streak ran.",
  payload: z.object({
    counterId: EventId,
    at: At,
    day: Day,
    streakDays: z.number().int().min(0),
  }),
  retain: false,
})
