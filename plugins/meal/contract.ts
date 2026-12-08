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

/** Why an extra food was eaten, when the owner says. */
export const EXTRA_REASONS = ['craving', 'hungry', 'social', 'stress', 'bored'] as const
export const ExtraReason = z.enum(EXTRA_REASONS)
export type ExtraReason = z.output<typeof ExtraReason>

/** The longest extra the owner can type: a sentence. */
export const EXTRA_MAX_CHARS = 500
/** The most foods one extra's words are split into. */
export const EXTRA_MAX_FOODS = 12

/** One food of an extra, with its estimated calories: `kcalEach` is for one unit of `amount`. */
export const ExtraFood = z.object({
  name: z.string().min(1).max(80).describe('The food, with no amount ("chocolate cookie")'),
  amount: z.number().min(0).max(100).describe('How many units were eaten; 1 when none is said'),
  kcalEach: z
    .number()
    .min(0)
    .max(5_000)
    .describe('Calories in ONE unit, never multiplied by amount'),
})
export type ExtraFood = z.output<typeof ExtraFood>

/** An extra food: something eaten that isn't on the plan, as the widget and Silas see it. */
export const Extra = z.object({
  id: z.string(),
  /** The food in the owner's words, amount included. */
  food: z.string(),
  reason: ExtraReason.nullable(),
  /** When it was eaten, HH:MM on the owner's clock; null when no time is known. */
  time: z.string().nullable(),
  /** The owner's allowed cheat meal: it never makes its day a fail day. */
  cheat: z.boolean(),
  /** The estimated calories of all of it; null until estimated. */
  kcal: z.number().nullable(),
  /** The foods in those words; null until estimated, empty when they hold no food. */
  foods: z.array(ExtraFood).nullable(),
})
export type Extra = z.output<typeof Extra>

/** A week's food off the plan, beside its average weight. */
export const OffPlanWeek = z.object({
  /** The week's Monday. */
  week: z.iso.date(),
  /** Estimated calories of the extra food, and of the cheat meals. */
  extraKcal: z.number(),
  cheatKcal: z.number(),
  /** How many entries have no estimate, so they are missing from the calories. */
  unestimated: z.number(),
  /** The mean of the week's weigh-ins, in the Weight portal's unit; null with none. */
  avgWeight: z.number().nullable(),
})
export type OffPlanWeek = z.output<typeof OffPlanWeek>

export const today = defineAction({
  name: 'meal.today',
  label: "Show today's checklist",
  description:
    'A coach\'s meal plan: the checklist for the meal day in progress, every food on the day\'s list (in a folder or not, a folder of supplements too) and every pin due (an item on a schedule of its own, such as a medication), each done or not done, what was trained that day, and the extra food logged that day (food off the plan). Use for "what have I eaten", "what\'s left today", "did I take my meds", "did I log the gym".',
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
    /** The extra food logged that day, oldest first: with any, the day ends as a fail day. */
    extras: z.array(Extra),
  }),
})

/**
 * A check (#1414, #1419): one flat answer a rule can ask about now. Named `meal.today_check`
 * because `meal.today` is the checklist tool, a public name that stays as it is.
 */
export const todayCheck = defineAction({
  name: 'meal.today_check',
  label: "Today's meal list",
  description:
    "Whether anything is logged on the owner's today (a tick or an extra food), and whether every item of the meal day in progress that isn't optional is ticked. A check an automation asks about now; no food is named.",
  input: z.object({}),
  output: z.object({
    /** A tick or an extra food on the owner's today, or the day ended with something ticked. */
    logged: z.boolean(),
    /** Every food and pin due that isn't optional is ticked; false with nothing due. */
    allTicked: z.boolean(),
  }),
  tool: false,
  check: true,
})

/** How a day stands for the day view: in progress, ended with a record, or never logged. */
export const DAY_VIEW_STATES = ['today', 'ended', 'untracked'] as const

/** One meal day as the body's Day tab shows it: the day in progress, or a day before it. */
export const DayView = z.object({
  /** The meal day in progress. */
  today: z.iso.date(),
  /** The first day that can be opened: the calendar's first day. */
  from: z.iso.date(),
  date: z.iso.date(),
  day: Day,
  /** In progress; ended, with a record; or a past day nobody logged. */
  state: z.enum(DAY_VIEW_STATES),
  /** The day's foods in list order; an id is for meal.tick with this date only. */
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
  trained: z.array(z.string()),
  failed: z.boolean(),
  extras: z.array(Extra),
  /** The items that aren't optional: done, and due. */
  done: z.number(),
  due: z.number(),
})
export type DayView = z.output<typeof DayView>

export const day = defineAction({
  name: 'meal.day',
  label: 'Show one meal day',
  description:
    "One meal day for the widget's Day tab: the day in progress, or with date a day before it within the calendar's four weeks, with its foods, pins, training, fail day and extra food.",
  input: z.object({
    date: z.iso
      .date()
      .optional()
      .describe('The meal day, YYYY-MM-DD; the day in progress if left out'),
  }),
  output: DayView,
  tool: false,
})

export const tick = defineAction({
  name: 'meal.tick',
  label: 'Tick or untick an item on a day',
  description:
    "Ticks or unticks one item on a meal day, from the widget: the day in progress, or a day already ended within the calendar's four weeks, whose record, perfect day and streak change with it.",
  input: z.object({
    date: z.iso.date().describe('The meal day, YYYY-MM-DD'),
    id: z.string().min(1).max(200).describe("The item's id, as meal.day gives it for that date"),
    done: z.boolean().describe('Ticked or not'),
  }),
  output: DayView,
  mutates: true,
  tool: false,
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
    'Meal plan: tick off a food or pin on the meal day in progress ("ate my rice", "had the chicken"), or with date on a day already ended, within the calendar\'s four weeks ("I did take my vitamin yesterday", "I had the rice on Monday"): that day\'s record, the perfect days and the streak change with it. Pass a distinctive part of its text as meal_today shows it, or "Folder: text" for a food in a folder. Several foods in one message go in one call, as `items`; say which of them the result could not tick. When the result has `ask`, do what it says at the end of your reply.',
  input: z
    .object({
      item: z.string().min(1).max(200).optional().describe("Part of the food's text: one food"),
      items: z
        .array(z.string().min(1).max(200))
        .min(1)
        .max(20)
        .optional()
        .describe(
          "Several foods in place of item, each by a part of its text, in the owner's words",
        ),
      date: z.iso
        .date()
        .optional()
        .describe(
          'The meal day to tick it on, YYYY-MM-DD, when the owner names a day already ended ("yesterday", "on Monday"): work it out from the date of the message. Leave it out for today: that ticks the meal day in progress, which runs until 04:00. Never a day after the meal day in progress.',
        ),
    })
    .refine(
      (i) => i.item !== undefined || i.items !== undefined,
      'Name a food, or several in items.',
    ),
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

export const undoEndDay = defineAction({
  name: 'meal.undo_end_day',
  label: 'Undo End day',
  description:
    'Meal plan: take back the last End day while the calendar is still on the day it ended, so that day is in progress again with its ticks and its log entry is gone. Only when the owner asks to undo or take back ending the day ("I ended the day by mistake", "undo end day").',
  input: z.object({}),
  output: Result,
  mutates: true,
  // It deletes the ended day's log entry (#515): Silas never runs it without asking.
  risk: 'delete',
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

/**
 * How many days meal.extras looks back over by default, and how many extras it lists at most: a
 * tool result is cut at 8,000 characters, and the counts matter more than the oldest rows.
 */
export const EXTRAS_DAYS = 30
export const EXTRAS_MAX_LISTED = 25

export const addExtra = defineAction({
  name: 'meal.add_extra',
  label: 'Log extra food',
  description:
    'Meal plan: log extra food, something the owner ate that is not on the plan, or their cheat meal, so it is kept for later analysis: the food in their words with its amount, its foods with your calorie estimate, why when they say, and when. A meal day with extra food ends as a fail day (one put on a day already ended makes that day a fail day at once); a cheat meal is allowed and never does. One call for everything eaten at once. Never for a food of the plan (meal_check ticks those). Use for "I had two cookies", "ate a slice of cake at 3", "I snacked on chips because I was bored", "log a burger as extra food", "my cheat meal was ramen", "I also had ice cream yesterday".',
  input: z.object({
    food: z
      .string()
      .min(1)
      .max(EXTRA_MAX_CHARS)
      .describe('What was eaten, in the owner\'s words, with the amount ("2 chocolate cookies")'),
    foods: z
      .array(ExtraFood)
      .max(EXTRA_MAX_FOODS)
      .optional()
      .describe(
        'The same words as separate foods, each with your middle estimate of its calories: one standard serving when no size is said, and calories the owner gives always win',
      ),
    cheat: z
      .boolean()
      .optional()
      .describe(
        "true when the owner calls it a cheat meal, false when they say it wasn't one. Leave it out otherwise: food on the owner's cheat meal day counts as one by itself",
      ),
    reason: ExtraReason.optional().describe(
      'Why, only when the owner says: craving, hungry, social (eating with others, an occasion), stress or bored. Leave it out otherwise; never guess',
    ),
    time: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .optional()
      .describe(
        'When it was eaten, HH:MM on a 24-hour clock, only when the owner says a time ("at 3pm" is 15:00). Leave it out for food eaten just now. A time before 04:00 is the night that ends a meal day: said the morning after with no date, it goes on the meal day before',
      ),
    date: z.iso
      .date()
      .optional()
      .describe(
        'The meal day it was eaten on, YYYY-MM-DD, when the owner names a day already ended ("yesterday", "last Monday"): work it out from the date of the message. Leave it out for today: that logs it on the meal day in progress, which runs until 04:00. Never a day after the meal day in progress.',
      ),
  }),
  output: Result.extend({
    /** The new extra's id, for meal_remove_extra. */
    id: z.string(),
    /** The meal day it counts on. */
    date: z.iso.date(),
    /** Extras on that day now. */
    extras: z.number(),
    /** That day is a fail day already (a past day, or one the owner counted). */
    failed: z.boolean(),
    /** It was logged as a cheat meal. */
    cheat: z.boolean(),
  }),
  mutates: true,
})

export const markCheat = defineAction({
  name: 'meal.mark_cheat',
  label: 'Count extra food as a cheat meal',
  description:
    'Meal plan: turn an extra food already logged into the cheat meal (cheat true), or a cheat meal back into extra food (cheat false), by its id as meal_today or meal_extras gives it (call one of them first). A cheat meal is allowed and never makes its day a fail day, so a day already ended stops being a fail day once no other extra food is left on it, unless the owner marked the day a fail day; turned back, it is one again. Use for "that pizza was my cheat meal", "the burger wasn\'t a cheat meal, count it".',
  input: z.object({
    id: z.string().min(1).max(64).describe("The extra's id, as meal_today or meal_extras gives it"),
    cheat: z.boolean().describe('true for a cheat meal, false for extra food'),
  }),
  output: Result.extend({
    /** The meal day it is on. */
    date: z.iso.date(),
    /** That day is a fail day now. */
    failed: z.boolean(),
  }),
  mutates: true,
})

/** Estimates the calories of every extra that has none yet (server/estimate.ts), from the widget. */
export const estimateExtras = defineAction({
  name: 'meal.estimate_extras',
  label: 'Estimate the extra food',
  description:
    'Splits the extra food that has no estimate yet into foods with their calories, with Claude.',
  input: z.object({}),
  output: z.object({
    ok: z.boolean(),
    /** How many were estimated. */
    estimated: z.number(),
  }),
  mutates: true,
  tool: false,
  timeoutMs: 60_000,
})

export const removeExtra = defineAction({
  name: 'meal.remove_extra',
  label: 'Remove an extra food',
  risk: 'delete',
  description:
    'Meal plan: remove one extra food that was logged by mistake, by its id as meal_today or meal_extras gives it (call one of them first). On the meal day in progress the day then no longer ends as a fail day when no extra is left; a day already ended stays a fail day until meal_fail_day takes that back. Use for "I didn\'t have the cookies after all", "remove that extra", "that wasn\'t extra, delete it".',
  input: z.object({
    id: z.string().min(1).max(64).describe("The extra's id, as meal_today or meal_extras gives it"),
  }),
  output: Result.extend({
    /** The meal day it was on. */
    date: z.iso.date(),
    /** Extras left on that day. */
    extras: z.number(),
  }),
  mutates: true,
})

export const extrasRead = defineAction({
  name: 'meal.extras',
  label: 'Show the extra food',
  description:
    'Meal plan: the extra food and cheat meals the owner logged (food off the plan) over the last so many days up to the meal day in progress, newest first, each with its id, day, food, calories, reason and time, plus how many days had any, the foods eaten most, the counts by reason, by weekday and by hour of the day, and each week\'s calories off the plan beside its average weight. Calories are estimates; compare whole weeks, and say so when there are fewer than four. Defaults to the last 30 days. Use for "what extra food did I eat this week", "what do I snack on most", "when do I usually go off the plan", "did my extra food show on the scale", "what did I have for my cheat meals", and before meal_remove_extra or meal_mark_cheat.',
  input: z.object({
    days: z
      .int()
      .min(1)
      .max(FAIL_MAX_DAYS)
      .default(EXTRAS_DAYS)
      .describe('How many days to look back over, today included'),
  }),
  output: z.object({
    ok: z.boolean(),
    /** The meal day in progress: the window's last day. */
    today: z.iso.date(),
    /** The window's length in days. */
    days: z.number(),
    /** Extras in the window, cheat meals included, and how many of them were cheat meals. */
    count: z.number(),
    cheats: z.number(),
    /** Days in the window with at least one. */
    daysWithExtras: z.number(),
    /** The extras, newest first, at most EXTRAS_MAX_LISTED. */
    extras: z.array(Extra.omit({ foods: true }).extend({ date: z.iso.date(), day: Day })),
    /** Extras in the window beyond those listed. */
    more: z.number(),
    /** How many had each reason, most first; `none` counts those with no reason said. */
    reasons: z.array(z.object({ reason: z.enum([...EXTRA_REASONS, 'none']), count: z.number() })),
    /** The foods eaten most, by name: how many times, and their calories in all. */
    foods: z.array(z.object({ name: z.string(), count: z.number(), kcal: z.number() })),
    /** The weeks the window touches, oldest first, at most 12, each whole. */
    weeks: z.array(OffPlanWeek),
    /** The unit of the weeks' weights; null when Weight is off or can't be read. */
    weightUnit: z.enum(['kg', 'lb']).nullable(),
    /** How many fell on each weekday. */
    weekdays: z.array(z.object({ day: Day, count: z.number() })),
    /** How many were eaten in each hour of the owner's clock (0 to 23), hours with none left out. */
    hours: z.array(z.object({ hour: z.number(), count: z.number() })),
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
  /** The extra food logged on the meal day in progress, oldest first. */
  extras: z.array(Extra),
  /** The weekday food off the plan counts as the cheat meal; null when the owner set none. */
  cheatDay: Day.nullable(),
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
      /** The extra food logged that day, oldest first; empty with none. */
      extras: z.array(Extra),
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
  /** The food off the plan in each of the four weeks, beside its average weight. */
  weeks: z.array(OffPlanWeek),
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

export const extraLogged = defineEvent({
  topic: 'meal.extraLogged',
  description:
    'Sent when an extra food (food off the plan) is logged for a meal day, or removed. Carries its id and the day, never the food.',
  payload: z.object({
    /** The extra's id, as meal.today and meal.extras give it. */
    extraId: EventId,
    /** The meal day it counts on. */
    date: z.iso.date(),
    day: Day,
    /** Logged now; false when it was removed. */
    logged: z.boolean(),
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
