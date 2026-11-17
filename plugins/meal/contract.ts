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

/** The group v0.1 shows pinned items (supplements, medication) under. */
export const PINS = 'Pins'

/** A plan as v0.1 keeps it in data\meal-plan.json: texts, no ids. */
export const LegacyPlan = z.object({
  split: z.array(z.string()),
  groups: z.array(z.object({ name: z.string(), items: z.array(z.string()) })),
  pins: z.array(
    z.object({
      name: z.string(),
      days: z.array(z.string()).optional(),
      everyDays: z.number().optional(),
      start: z.string().optional(),
    }),
  ),
})
export type LegacyPlan = z.output<typeof LegacyPlan>

const Result = z.object({ ok: z.boolean(), result: z.string() })

export const today = defineAction({
  name: 'meal.today',
  description:
    'Coach\'s meal plan: the checklist for the meal day in progress, every food, supplement and medication item with done or not done. Use for "what have I eaten", "what\'s left today", "did I take my meds".',
  input: z.object({}),
  output: z.object({
    ok: z.boolean(),
    day: Day,
    date: z.iso.date(),
    groups: z.array(
      z.object({
        group: z.string(),
        items: z.array(z.object({ id: z.string(), item: z.string(), done: z.boolean() })),
      }),
    ),
  }),
})

export const plan = defineAction({
  name: 'meal.plan',
  description:
    'Meal plan: the whole plan (meal groups with foods and amounts, training split, pinned items such as supplements and medication with their schedule).',
  input: z.object({}),
  output: z.object({ ok: z.boolean(), plan: LegacyPlan }),
})

export const check = defineAction({
  name: 'meal.check',
  description:
    'Meal plan: tick off an item on the meal day in progress ("ate my rice", "had the chicken"). Pass a distinctive part of the item name as it appears in meal_today.',
  input: z.object({ item: z.string().min(1).max(200).describe('Part of the item name') }),
  output: Result,
  mutates: true,
})

export const editPlan = defineAction({
  name: 'meal.edit_plan',
  description:
    'Meal plan: Claude rewrites the plan from a plain-language edit ("swap chicken for turkey in meal 3"), for the widget\'s edit box and /plan. Silas changes the plan with meal_change_plan.',
  input: z.object({ change: z.string().min(1).max(1000).describe('The change to make') }),
  output: Result,
  mutates: true,
  tool: false,
  timeoutMs: 180_000,
})

/** How many ended days meal.history looks at by default, and at most. */
export const HISTORY_DAYS = 30
export const HISTORY_MAX_DAYS = 120

export const CHANGE_OPS = [
  'add_item',
  'remove_item',
  'rename_item',
  'move_item',
  'add_group',
  'remove_group',
  'set_split',
  'add_pin',
  'remove_pin',
  'reschedule_pin',
] as const

const Name = z.string().min(1).max(200)

export const changePlan = defineAction({
  name: 'meal.change_plan',
  description:
    "Meal plan: change the plan itself, one or more changes saved together (all or none). Name items and pins by their text as meal_plan shows it; a distinctive part is enough when only one matches. Fields per op: add_item (group, text), remove_item (item), rename_item (item, text: the new text, amount included), move_item (item, group), add_group (group), remove_group (group: its items go too), set_split (split: the training split's day names in order), add_pin (text, then days or everyDays, counted from today), remove_pin (item), reschedule_pin (item, then days or everyDays, counted from today). A swap is a rename_item. Returns a one-line summary.",
  input: z.object({
    changes: z
      .array(
        z.object({
          op: z.enum(CHANGE_OPS),
          item: Name.optional().describe('The item or pin to change, as meal_plan shows it'),
          text: Name.optional().describe('The new item or pin text, with its amount or dose'),
          group: Name.optional().describe('The meal group to add to, move to, add or remove'),
          split: z.array(Name).min(1).max(14).optional().describe('The training split, in order'),
          days: z.array(Day).min(1).max(7).optional().describe('Weekdays a pin is due'),
          everyDays: z.int().min(1).max(365).optional().describe('A pin due every so many days'),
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
    /** Each item ("Group: item"): the days it was done of the days it was due. */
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
  description:
    'Meal plan: end the meal day in progress and log it, moving to the next day. Only when the owner asks to end or close out the day.',
  input: z.object({}),
  output: Result,
  mutates: true,
})

export const ask = defineAction({
  name: 'meal.ask',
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
  groups: z.array(z.object({ name: z.string(), pins: z.boolean(), rows: z.array(Row) })),
  /** Logged days so far, for the Ask panel. */
  loggedDays: z.number(),
  editing: z.boolean(),
  updatedAt: z.iso.datetime(),
})
export type Dashboard = z.output<typeof Dashboard>

export const dashboard = defineAction({
  name: 'meal.dashboard',
  description: 'Everything the meal widget shows: the week grid, the split, the streak.',
  input: z.object({}),
  output: Dashboard,
  tool: false,
})

export const DAY_STATES = ['perfect', 'partial', 'missed', 'untracked', 'today', 'future'] as const

export const Recent = z.object({
  /** The meal day in progress. */
  today: z.iso.date(),
  /** Four weeks, Monday first, ending with this one: how each day went. */
  days: z.array(
    z.object({
      date: z.iso.date(),
      day: Day,
      /** Ended perfect, partly or with nothing done; not logged; the day in progress; to come. */
      state: z.enum(DAY_STATES),
      /** Non-optional items done and due; null when the day wasn't logged. */
      done: z.number().nullable(),
      due: z.number().nullable(),
    }),
  ),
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
  description: "The meal widget's History tab: the last four weeks, day by day, and a few stats.",
  input: z.object({}),
  output: Recent,
  tool: false,
})

export const clearWeek = defineAction({
  name: 'meal.clear_week',
  risk: 'delete',
  description:
    "Meal plan: untick everything in the week in progress. History isn't touched. Only when the owner asks to clear or reset the week.",
  input: z.object({}),
  output: Result,
  mutates: true,
})

export const toggle = defineAction({
  name: 'meal.toggle',
  description: 'Ticks or unticks one item on one day of the week in progress, from the widget.',
  input: z.object({ day: Day, id: z.string().min(1).max(200), done: z.boolean() }),
  output: Dashboard,
  mutates: true,
  tool: false,
})

export const split = defineAction({
  name: 'meal.split',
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
  description: 'Moves a food to another meal, from the widget; its ticks go with it.',
  input: z.object({ id: z.string().min(1).max(200), to: z.string().min(1).max(200) }),
  output: Dashboard,
  mutates: true,
  tool: false,
})

export const importPdf = defineAction({
  name: 'meal.import_pdf',
  description: "Reads a new plan from the coach's PDF with AI, from the widget.",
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
    'Sent when an item of the plan is ticked or unticked for a day of the week in progress. Carries its id, never its text.',
  payload: z.object({
    /** The plan item's id, as meal.today and meal.dashboard give it. */
    itemId: EventId,
    day: Day,
    done: z.boolean(),
    /** A pinned item (a supplement or a medication), not a food. */
    pinned: z.boolean(),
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
