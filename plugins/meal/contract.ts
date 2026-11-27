// Meal's public contract: what its widget, the assistant and HTTP callers see. No server code
// here, so the widget imports it too. v0.1's six tools keep their action names (meal.today …
// meal.ask) and result shapes. Silas's tools return data and never call AI (#138), so meal.ask
// and meal.edit_plan are no longer tools: they stay for the widget and /plan, and Silas uses
// meal.history and meal.change_plan.
import { defineAction, defineEvent, EventId } from '@silas/sdk'
import { z } from 'zod'

export const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const
export const Day = z.enum(DAYS)
export type Day = z.output<typeof Day>

/**
 * The pins' one heading: the group v0.1's exports write them under, and the heading the pins due
 * get on the day's list (the widget, the glance, /meal and the reminder). No folder can take it;
 * any other name, "Supplements" too, is free for a folder.
 */
export const PINS = 'Pins'

/** A pin as the plan files keep it: a supplement or a medication with its schedule. */
const Pin = z.object({
  name: z.string(),
  days: z.array(z.string()).optional(),
  everyDays: z.number().optional(),
  start: z.string().optional(),
})

/**
 * A plan as v0.1 keeps it in data\meal-plan.json: groups of texts, no ids. The export writes a
 * group per folder and one named '' with the loose foods (ADR-0043).
 */
export const LegacyPlan = z.object({
  split: z.array(z.string()),
  groups: z.array(z.object({ name: z.string(), items: z.array(z.string()) })),
  pins: z.array(Pin),
})
export type LegacyPlan = z.output<typeof LegacyPlan>

const Result = z.object({ ok: z.boolean(), result: z.string() })

/** A rest day's name in the day's training, when the split has no day of that name. */
export const REST = 'Rest'

/**
 * What a day's training can be: the split's days in order, and Rest after them when the split
 * has no rest day of its own (any case).
 */
export const trainingChoices = (split: readonly string[]): string[] =>
  split.some((s) => s.trim().toLowerCase() === REST.toLowerCase()) ? [...split] : [...split, REST]

export const today = defineAction({
  name: 'meal.today',
  label: "Show today's checklist",
  description:
    'A coach\'s meal plan: the checklist for the meal day in progress, every food on the day\'s list (in a folder or not, a folder of supplements too) and every pin due (an item on a schedule of its own, such as a medication), each done or not done, and what was trained that day. Use for "what have I eaten", "what\'s left today", "did I take my meds", "did I log the gym".',
  input: z.object({}),
  output: z.object({
    ok: z.boolean(),
    day: Day,
    date: z.iso.date(),
    /** The day's foods in list order; `folder` is the meal folder it is in, or null. */
    foods: z.array(
      z.object({
        id: z.string(),
        item: z.string(),
        folder: z.string().nullable(),
        optional: z.boolean(),
        done: z.boolean(),
      }),
    ),
    /** The pins due that day. */
    pins: z.array(z.object({ id: z.string(), item: z.string(), done: z.boolean() })),
    /** What was trained that day: split day names, or Rest; empty until it is logged. */
    trained: z.array(z.string()),
    /** The owner counted the day as a fail day (meal_fail_day). */
    failed: z.boolean(),
  }),
})

export const plan = defineAction({
  name: 'meal.plan',
  label: 'Show the meal plan',
  description:
    'Meal plan: the whole plan. The list of foods with their amounts, each in a folder (a meal the owner made) or not; the folders in order; the training split; and the pins (items on a schedule of their own, such as medication, listed under "Pins") with their schedule.',
  input: z.object({}),
  output: z.object({
    ok: z.boolean(),
    plan: z.object({
      split: z.array(z.string()),
      foods: z.array(
        z.object({ text: z.string(), folder: z.string().nullable(), optional: z.boolean() }),
      ),
      folders: z.array(z.string()),
      pins: z.array(Pin),
    }),
  }),
})

export const check = defineAction({
  name: 'meal.check',
  label: 'Tick a food',
  description:
    'Meal plan: tick off a food or pin on the meal day in progress ("ate my rice", "had the chicken"). Pass a distinctive part of its text as meal_today shows it, or "Folder: text" for a food in a folder. When the result has `ask`, do what it says at the end of your reply.',
  input: z.object({ item: z.string().min(1).max(200).describe("Part of the food's text") }),
  output: Result.extend({
    ask: z
      .string()
      .optional()
      .describe(
        "A question to end the reply with: the day's training isn't logged yet, late in the day",
      ),
  }),
  mutates: true,
})

export const editPlan = defineAction({
  name: 'meal.edit_plan',
  label: 'Rewrite the plan from words',
  description:
    'Meal plan: Claude rewrites the plan from a plain-language edit ("swap chicken for turkey in meal 3"), for the widget\'s edit box and /plan. Silas changes the plan with meal_change_plan.',
  input: z.object({ change: z.string().min(1).max(1000).describe('The change to make') }),
  output: Result,
  mutates: true,
  tool: false,
  timeoutMs: 180_000,
})

/** How far back meal.train puts a past day's training right: the calendar's four weeks. */
export const TRAIN_MAX_DAYS = 28

export const train = defineAction({
  name: 'meal.train',
  label: "Log the day's training",
  description:
    'Meal plan: log what the owner trained on a meal day (the gym day): the meal day in progress, or with date one already ended, at most 28 days back. Give the training split\'s day names as meal_plan shows them, a distinctive part being enough ("back" for "Back & Traps"), or Rest for a rest day. It replaces what was logged for that day, so pass everything trained; an empty list clears it. A past day keeps its food as it was. Use for "hit back today", "did chest and arms", "rest day", "no gym today", "I did legs yesterday", "Monday was a rest day", or a reply to the question whether they trained.',
  input: z.object({
    split: z
      .array(z.string().min(1).max(200))
      .max(14)
      .describe('The split days trained, or ["Rest"]; [] clears the day'),
    date: z.iso
      .date()
      .optional()
      .describe(
        'The meal day trained, YYYY-MM-DD, when the owner names a day already ended ("yesterday", "last Monday", "the 20th"): work it out from the date of the message; at most 28 days back. Leave it out for today: that logs the meal day in progress, which runs until 04:00. Never a day after the meal day in progress.',
      ),
  }),
  output: z.object({
    ok: z.boolean(),
    result: z.string(),
    /** What is logged for the day now, in the split's order. */
    trained: z.array(z.string()),
  }),
  mutates: true,
})

/** How many ended days meal.history looks at by default, and at most. */
export const HISTORY_DAYS = 30
export const HISTORY_MAX_DAYS = 120

/** The ops; `add_group` and `remove_group` are `add_folder` and `remove_folder` by their old names. */
export const CHANGE_OPS = [
  'add_item',
  'remove_item',
  'rename_item',
  'move_item',
  'add_folder',
  'rename_folder',
  'remove_folder',
  'add_group',
  'remove_group',
  'set_split',
  'add_pin',
  'remove_pin',
  'reschedule_pin',
  'set_optional',
] as const

const Name = z.string().min(1).max(200)

export const changePlan = defineAction({
  name: 'meal.change_plan',
  label: 'Change the meal plan',
  description:
    'Meal plan: change the plan itself, one or more changes saved together (all or none). Name a food by its text as meal_plan shows it, or "Folder: text" for one in a folder, and a pin or a folder by its name; a distinctive part is enough when only one matches. A food or pin may be named by its id (as meal_today gives it) in place of item, which matches that one only. Fields per op: add_item (text; folder to put it in a folder, else it goes on the list), remove_item (item), rename_item (item, text: the new text, amount included), move_item (item; folder to move it into a folder, none to take it out of its folder), add_folder (folder: any name but "Pins", the heading of the pins), rename_folder (folder, text: the new name), remove_folder (folder: its foods stay on the list), set_split (split: the training split\'s day names in order), add_pin (text, then days or everyDays, counted from today), remove_pin (item), reschedule_pin (item, then days or everyDays, counted from today), set_optional (item, optional: true to make a food optional, so it no longer counts toward the day being done, or false to make it required). add_group and remove_group mean add_folder and remove_folder, and group means folder. A swap is a rename_item. Returns a one-line summary.',
  input: z.object({
    changes: z
      .array(
        z.object({
          op: z.enum(CHANGE_OPS),
          item: Name.optional().describe('The food or pin to change, as meal_plan shows it'),
          id: Name.optional().describe(
            "The food's or pin's id, as meal_today gives it, in place of item: that one only",
          ),
          text: Name.optional().describe('The new food or pin text, with its amount or dose'),
          folder: Name.optional().describe(
            'The folder to put a food in, move it into, add, rename or remove',
          ),
          group: Name.optional().describe('The same as folder, by its old name'),
          split: z.array(Name).min(1).max(14).optional().describe('The training split, in order'),
          days: z.array(Day).min(1).max(7).optional().describe('Weekdays a pin is due'),
          everyDays: z.int().min(1).max(365).optional().describe('A pin due every so many days'),
          optional: z
            .boolean()
            .optional()
            .describe('For set_optional: true makes the food optional, false makes it required'),
        }),
      )
      .min(1)
      .max(20)
      .describe('The changes, saved together or not at all'),
  }),
  output: Result,
  mutates: true,
})

export const history = defineAction({
  name: 'meal.history',
  label: 'Show how the plan went',
  description:
    "Meal plan: adherence stats over ended days, for questions about streaks, misses, consistency and trends. Perfect days and the streak, each item's done-of-due count, the items missed most, a weekday pattern and the training days. Defaults to the last 30 ended days; at most 120. For today's checklist use meal_today.",
  input: z.object({
    from: z.iso.date().optional().describe('First day (YYYY-MM-DD); the last 30 days if left out'),
    to: z.iso.date().optional().describe('Last day (YYYY-MM-DD); the last ended day if left out'),
  }),
  output: z.object({
    ok: z.boolean(),
    /** The ended days looked at: the first and last date, and how many. */
    from: z.iso.date().nullable(),
    to: z.iso.date().nullable(),
    days: z.number(),
    /** Ended days in the range left out because only the latest HISTORY_MAX_DAYS count. */
    leftOut: z.number(),
    perfectDays: z.number(),
    /** Perfect days in a row up to the day in progress, as the widget shows it. */
    streak: z.number(),
    /** The longest run of perfect days in the range. */
    bestStreak: z.number(),
    /** Each item ("Folder: text", or the text alone for a loose food): the days it was done of the days it was due. */
    items: z.array(
      z.object({
        item: z.string(),
        done: z.number(),
        due: z.number(),
        optional: z.boolean().optional(),
      }),
    ),
    /** Items in the history beyond the first 60, left out of `items`. */
    moreItems: z.number(),
    /** The non-optional items missed most, most first (at most 5). */
    missedMost: z.array(z.object({ item: z.string(), missed: z.number() })),
    /** Per weekday: ended days, perfect ones, and non-optional items done of due. */
    weekdays: z.array(
      z.object({
        day: Day,
        days: z.number(),
        perfect: z.number(),
        done: z.number(),
        due: z.number(),
      }),
    ),
    /** Days with any training, and how often each split day was trained. */
    trainedDays: z.number(),
    training: z.array(z.object({ split: z.string(), days: z.number() })),
  }),
})

export const endDay = defineAction({
  name: 'meal.end_day',
  label: 'End the meal day',
  description:
    'Meal plan: end the meal day in progress and log it, moving to the next day. Only when the owner asks to end or close out the day.',
  input: z.object({}),
  output: Result,
  mutates: true,
})

/** The fail days' window the widget, the tile and meal.fail_day count: today and the 6 before. */
export const FAIL_WINDOW_DAYS = 7
/** The longest window meal.fail_days looks back over. */
export const FAIL_MAX_DAYS = 366

export const failDay = defineAction({
  name: 'meal.fail_day',
  label: 'Count the day as a fail day',
  description:
    'Meal plan: count a meal day as a fail day (the owner went off the plan), or take that back with failed false: the meal day in progress, or with date any day before it. A fail day is never a perfect day, so it ends the streak; a past day\'s record and the streak change at once. Returns the day marked and the fail days in the last 7 days. Use for "count today as a fail day", "today was a fail day", "I blew my diet today", "make last Monday a fail day", "yesterday was a fail day", "not a fail day after all".',
  input: z.object({
    // Always said, never a default: Claude's strict tools write optional fields in the schema's
    // order, and with two of them the real model left this one out six times running when it
    // wrote the date first, so a fail day could be put on a past day and not taken off.
    failed: z
      .boolean()
      .describe('true counts the day as a fail day; false takes the fail day back'),
    date: z.iso
      .date()
      .optional()
      .describe(
        'The day to mark, YYYY-MM-DD, when the owner names a day other than today ("last Monday", "yesterday", "the 20th"): work it out from the date of the message. Leave it out for today: that marks the meal day in progress, which runs until 04:00. Only when the owner already ended today (meal_today then names tomorrow as the day in progress) give today\'s date. Never a day after the meal day in progress.',
      ),
  }),
  output: Result.extend({
    /** The day marked. */
    date: z.iso.date(),
    /** That day is a fail day now. */
    failed: z.boolean(),
    /** Fail days in the last FAIL_WINDOW_DAYS days, the day in progress included. */
    failDays: z.number(),
  }),
  mutates: true,
})

export const failDaysRead = defineAction({
  name: 'meal.fail_days',
  label: 'Show the fail days',
  description:
    'Meal plan: the fail days the owner counted (days marked as off the plan), over the last so many days up to the meal day in progress: how many, their dates newest first, whether today is one, and how many there are in all. Defaults to the last 7 days. Use for "how many fail days this week", "when was my last fail day", "how many fail days this month".',
  input: z.object({
    days: z
      .int()
      .min(1)
      .max(FAIL_MAX_DAYS)
      .default(FAIL_WINDOW_DAYS)
      .describe('How many days to look back over, today included'),
  }),
  output: z.object({
    ok: z.boolean(),
    /** The meal day in progress: the window's last day. */
    today: z.iso.date(),
    /** The day in progress is a fail day. */
    failedToday: z.boolean(),
    /** The window's length in days. */
    days: z.number(),
    /** Fail days in the window. */
    count: z.number(),
    /** Their dates, newest first. */
    dates: z.array(z.iso.date()),
    /** Every fail day ever counted. */
    total: z.number(),
  }),
})

export const ask = defineAction({
  name: 'meal.ask',
  label: 'Answer a question about the plan',
  description:
    "Meal plan: Claude answers a question about adherence over past days, for the widget's Ask panel. Silas uses meal_history.",
  input: z.object({ question: z.string().min(1).max(1000).describe('The question, in full') }),
  output: z.object({ ok: z.boolean(), answer: z.string() }),
  tool: false,
  timeoutMs: 120_000,
})

export const Cell = z.object({
  day: Day,
  /** Whether the item is on that day's list (pins have schedules; foods are every day). */
  due: z.boolean(),
  done: z.boolean(),
})

export const Row = z.object({
  id: z.string(),
  text: z.string(),
  /** The folder a food is in, or null for a loose food and for every pin. */
  folder: z.string().nullable(),
  optional: z.boolean(),
  cells: z.array(Cell),
})

export const Dashboard = z.object({
  /** The Monday the week in progress starts on. */
  week: z.iso.date(),
  /** The meal day in progress: the calendar's (it turns at 04:00), or the next after End day. */
  cur: Day,
  /** Its date. */
  date: z.iso.date(),
  streak: z.number(),
  split: z.array(z.object({ name: z.string(), on: z.boolean() })),
  /** What was trained on the meal day in progress: split day names, or Rest; empty until logged. */
  trained: z.array(z.string()),
  /** The meal day in progress is a fail day. */
  failed: z.boolean(),
  /** Fail days in the last FAIL_WINDOW_DAYS days, the day in progress included. */
  failDays: z.number(),
  /** The list of foods in order, each with the folder it is in (ADR-0043). */
  foods: z.array(Row),
  /** Every folder in order, empty ones too. */
  folders: z.array(z.string()),
  /** The pins, each due on its own days. */
  pins: z.array(Row),
  /** Logged days so far, for the Ask panel. */
  loggedDays: z.number(),
  editing: z.boolean(),
  updatedAt: z.iso.datetime(),
})
export type Dashboard = z.output<typeof Dashboard>

export const dashboard = defineAction({
  name: 'meal.dashboard',
  label: 'Show the meal widget',
  description: 'Everything the meal widget shows: the week grid, the split, the streak.',
  input: z.object({}),
  output: Dashboard,
  tool: false,
})

export const DAY_STATES = [
  'perfect',
  'partial',
  'missed',
  'failed',
  'untracked',
  'today',
  'future',
] as const

export const Recent = z.object({
  /** The meal day in progress. */
  today: z.iso.date(),
  /** Four weeks, Monday first, ending with this one: how each day went. */
  days: z.array(
    z.object({
      date: z.iso.date(),
      day: Day,
      /**
       * Ended perfect, partly or with nothing done; counted as a fail day; not logged; the day in
       * progress; to come.
       */
      state: z.enum(DAY_STATES),
      /** Non-optional items done and due; null when the day wasn't logged. */
      done: z.number().nullable(),
      due: z.number().nullable(),
      /**
       * What was trained that day, split day names or Rest: an ended day's from its record, or,
       * on a day with no record, as put right afterwards (meal.train with a date; the day stays
       * not tracked for food); the day in progress's as logged so far. Empty when nothing was
       * logged, and on a day to come.
       */
      trained: z.array(z.string()),
      /**
       * The non-optional items left undone on an ended day, as its record names them ("Folder:
       * text", or the text alone). Empty on a day that wasn't logged, in progress or to come.
       */
      missed: z.array(z.string()),
      /**
       * The day's weigh-in from the Weight portal (`uses`), in `weightUnit`; null with none that
       * day, and on every day when Weight is off or can't be read.
       */
      weight: z.number().nullable(),
      /**
       * The day's recovery %, day strain, hours slept and sleep performance % from the WHOOP
       * portal (`uses`): each null when WHOOP has none for the day, and on every day when WHOOP is
       * off, not connected or can't be read.
       */
      recovery: z.number().nullable(),
      strain: z.number().nullable(),
      sleepHours: z.number().nullable(),
      sleepPct: z.number().nullable(),
    }),
  ),
  /** The weigh-ins' unit; null when Weight is off or can't be read. */
  weightUnit: z.enum(['kg', 'lb']).nullable(),
  /**
   * The split days trained over the four weeks, the day in progress included, in the plan's
   * order with Rest last: how many days each, and the last one's date. A name the plan no longer
   * has follows them. Empty when nothing was logged.
   */
  training: z.array(z.object({ split: z.string(), days: z.number(), last: z.iso.date() })),
  perfectDays: z.number(),
  bestStreak: z.number(),
  /** Non-optional items done of due over the logged days, 0–100; null with none logged. */
  donePct: z.number().nullable(),
  missedMost: z.array(z.object({ item: z.string(), missed: z.number() })),
  /** The last few logged days, newest first, with what was missed. */
  lately: z.array(
    z.object({
      date: z.iso.date(),
      day: Day,
      perfect: z.boolean(),
      done: z.number(),
      due: z.number(),
      missed: z.array(z.string()),
    }),
  ),
})
export type Recent = z.output<typeof Recent>

export const recent = defineAction({
  name: 'meal.recent',
  label: 'Show the last four weeks',
  description: "The meal widget's History tab: the last four weeks, day by day, and a few stats.",
  input: z.object({}),
  output: Recent,
  tool: false,
})

export const clearWeek = defineAction({
  name: 'meal.clear_week',
  label: 'Untick the whole week',
  risk: 'delete',
  description:
    "Meal plan: untick everything in the week in progress. History isn't touched. Only when the owner asks to clear or reset the week.",
  input: z.object({}),
  output: Result,
  mutates: true,
})

export const toggle = defineAction({
  name: 'meal.toggle',
  label: 'Tick or untick an item',
  description: 'Ticks or unticks one item on one day of the week in progress, from the widget.',
  input: z.object({ day: Day, id: z.string().min(1).max(200), done: z.boolean() }),
  output: Dashboard,
  mutates: true,
  tool: false,
})

export const split = defineAction({
  name: 'meal.split',
  label: 'Switch a training split',
  description: 'Switches one training split chip, or clears them all, from the widget.',
  input: z.object({
    name: z.string().min(1).max(200).optional(),
    reset: z.boolean().default(false),
  }),
  output: Dashboard,
  mutates: true,
  tool: false,
})

export const move = defineAction({
  name: 'meal.move',
  label: 'Move a food to a folder',
  description:
    'Moves a food into a folder (its name) or out of its folder (null), from the widget; its ticks stay with it.',
  input: z.object({ id: z.string().min(1).max(200), to: z.string().min(1).max(200).nullable() }),
  output: Dashboard,
  mutates: true,
  tool: false,
})

export const importPdf = defineAction({
  name: 'meal.import_pdf',
  label: 'Read a plan from a PDF',
  description: "Reads a new plan from a coach's PDF with AI, from the widget.",
  input: z.object({
    /** The PDF, base64 without a data: prefix; at most 10 MB. */
    pdf: z.base64().max(Math.ceil((10 * 1024 * 1024) / 3) * 4),
  }),
  output: Dashboard,
  mutates: true,
  tool: false,
  timeoutMs: 240_000,
})

export const updated = defineEvent({
  topic: 'meal.updated',
  description: 'Sent when the plan or the week changes.',
  payload: z.object({ at: z.iso.datetime() }),
})

export const checked = defineEvent({
  topic: 'meal.checked',
  description:
    'Sent when a food or pin of the plan is ticked or unticked for a day of the week in progress. Carries its id, never its text.',
  payload: z.object({
    /** The food's or pin's id, as meal.today and meal.dashboard give it. */
    itemId: EventId,
    day: Day,
    done: z.boolean(),
    /** A pinned item (a supplement or a medication), not a food. */
    pinned: z.boolean(),
    at: z.iso.datetime(),
  }),
  retain: false,
})

export const trainingLogged = defineEvent({
  topic: 'meal.trained',
  description:
    "Sent when the training logged for a meal day changes: the day in progress, or a day already ended put right (meal.train with a date). Whether any is logged now, and whether it's a rest day. Carries no split day's name.",
  payload: z.object({
    /** The meal day's date. */
    date: z.iso.date(),
    day: Day,
    /** Something is logged for the day now (a split day or Rest). */
    logged: z.boolean(),
    /** What is logged is Rest alone. */
    rest: z.boolean(),
    at: z.iso.datetime(),
  }),
  retain: false,
})

export const dayFailed = defineEvent({
  topic: 'meal.dayFailed',
  description:
    'Sent when the owner counts a meal day as a fail day (the day in progress or a past one), or takes that back.',
  payload: z.object({
    /** The meal day's date. */
    date: z.iso.date(),
    day: Day,
    /** It is a fail day now. */
    failed: z.boolean(),
    at: z.iso.datetime(),
  }),
  retain: false,
})

export const dayEnded = defineEvent({
  topic: 'meal.dayEnded',
  description:
    'Sent when the meal day in progress is ended and logged, with whether it was perfect and the streak it makes.',
  payload: z.object({
    /** The date of the day that ended. */
    date: z.iso.date(),
    day: Day,
    perfect: z.boolean(),
    /** Perfect days in a row, as the widget shows it after the day ended. */
    streak: z.number().int().min(0),
    at: z.iso.datetime(),
  }),
  retain: false,
})
