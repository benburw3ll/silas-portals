// Weight's public contract: what its widget, the assistant and HTTP callers see. No server code
// here, so the widget imports it too. Names are public: once released, renaming an action or
// event needs an alias. Weights are in the owner's unit (the profile's units.weight).
import { defineAction, defineEvent } from '@silas/sdk'
import { z } from 'zod'

export const Unit = z.enum(['kg', 'lb'])
const Day = z.iso.date()

export const WeightPoint = z.object({ date: Day, weight: z.number() })

/**
 * The goal weight and where the owner stands against it. `toGo` is how far the 7-day average
 * (the latest weigh-in when the last 7 days have none) is from the goal, 0 once it is reached
 * and null with no weigh-in at all.
 */
export const Goal = z.object({
  weight: z.number(),
  toGo: z.number().nullable(),
  reached: z.boolean(),
  /** The way toward it (#1434): down from a higher weight, up from a lower one; null with no side. */
  toward: z.enum(['down', 'up']).nullable().optional(),
})

export const History = z.object({
  unit: Unit,
  /** Only when nothing has been logged yet. */
  message: z.string().optional(),
  range: z.object({ from: Day, to: Day }).optional(),
  count: z.number().int(),
  wholeLog: z
    .object({ entries: z.number().int(), first: WeightPoint, latest: WeightPoint })
    .optional(),
  start: WeightPoint.optional(),
  end: WeightPoint.optional(),
  change: z.number().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  avg: z.number().optional(),
  /** The last 7 days' average, today included, whatever the range; absent with no weigh-in in them. */
  avg7: z.number().optional(),
  /** The goal weight, when one is set. */
  goal: Goal.optional(),
  lastBeforeRange: WeightPoint.optional(),
  /** Each weigh-in, up to 90 of them. */
  entries: z.array(WeightPoint).optional(),
  /** Instead of entries, over 90 weigh-ins: Monday-based weeks. */
  weeklyAvg: z.array(z.object({ weekOf: Day, avg: z.number(), n: z.number().int() })).optional(),
})

export const history = defineAction({
  name: 'weight.history',
  description:
    'Weight log (daily scale weigh-ins): entries and stats (start, end, change, min, max, average) for a date range; defaults to the last 30 days. Also the average of the last 7 days (avg7) and, when one is set, the goal weight with how far that average is from it. Use for any question about body weight, trend, progress or the goal.',
  input: z.object({
    from: Day.optional().describe('First day, inclusive (YYYY-MM-DD).'),
    to: Day.optional().describe('Last day, inclusive (YYYY-MM-DD); default today.'),
  }),
  output: History,
})

export const log = defineAction({
  name: 'weight.log',
  label: 'Log a weigh-in',
  description:
    'Weight log: record a weigh-in in the owner\'s unit ("weighed 182.4 this morning", "180.2 this am", "log 181"). It is for today unless the owner\'s message names another day: "this morning" and "this am" are today, even just after midnight. A new reading for today replaces today\'s without asking; say in the answer what it replaced (the result\'s `replaced`). A past day that already has a weigh-in keeps it unless `replace` is true: without it nothing is saved and the call answers with the weigh-in that day has, so ask the owner before calling again. For any run of days or 7-day trend in the answer, use the result\'s `streak`, `avg7` and `avg7Change`: never count or work one out yourself. `avg7Change` is against the week before, so say that with it ("down 0.5 from the week before").',
  input: z.object({
    weight: z.number().describe("The weight, in the owner's unit."),
    date: Day.optional().describe(
      'Day of the weigh-in (YYYY-MM-DD). Leave it out for today; set it only when the owner\'s message names another day ("yesterday", "on Monday"). "This morning" and "this am" are today.',
    ),
    replace: z
      .boolean()
      .optional()
      .describe(
        "True to replace the weigh-in a past day already has. Set it only when the owner's message named that day or the owner said yes to replacing it. Today's is replaced without it.",
      ),
  }),
  output: z.object({
    unit: Unit,
    saved: WeightPoint,
    replaced: z.number().optional(),
    streak: z.int().describe('Days in a row with a weigh-in, up to now.'),
    avg7: z.number().optional().describe('The average of the last 7 days, today included.'),
    avg7Change: z
      .number()
      .optional()
      .describe('avg7 less the average of the 7 days before it: the change from the week before.'),
  }),
  mutates: true,
})

export const setGoal = defineAction({
  name: 'weight.setGoal',
  label: 'Set the goal weight',
  description:
    'Weight log: set or change the goal weight in the owner\'s unit ("my goal weight is 190", "aim for 185"); null clears it. The widget and the desktop tile then show how far the 7-day average is from it. Not a weigh-in: use weight.log for those.',
  input: z.object({
    weight: z
      .number()
      .nullable()
      .describe("The goal weight, in the owner's unit; null for no goal."),
  }),
  output: z.object({
    unit: Unit,
    /** The goal now; null when it was cleared. */
    goal: z.number().nullable(),
    /** The goal it replaced, when there was one. */
    replaced: z.number().optional(),
  }),
  mutates: true,
  automatable: false,
})

const Delta = z.object({ delta: z.number(), from: WeightPoint }).nullable()

export const Dashboard = z.object({
  unit: Unit,
  /** The owner's day. */
  today: Day,
  /** Today's weigh-in, if there is one. */
  todayEntry: z.object({ weight: z.number(), loggedAt: z.iso.datetime().nullable() }).nullable(),
  /** Every weigh-in, oldest first, with v0.1's trailing 7-day average. */
  series: z.array(z.object({ date: Day, weight: z.number(), avg7: z.number() })),
  current: WeightPoint.nullable(),
  /** The average of the last 7 days' weigh-ins, today included, and how many; null with none. */
  avg7: z.object({ weight: z.number(), n: z.number().int() }).nullable(),
  /** The goal weight; null when none is set. */
  goal: Goal.nullable(),
  change7: Delta,
  change30: Delta,
  sinceStart: Delta,
  /** 12 weeks, oldest first, Monday-based; null where nothing was logged. */
  weeks: z.array(z.object({ start: Day, avg: z.number().nullable(), n: z.number().int() })),
  streak: z.number().int(),
  /** Days logged out of the days shown in the 12-week heatmap. */
  logged: z.object({ days: z.number().int(), of: z.number().int() }),
  updatedAt: z.iso.datetime().nullable(),
})

export const dashboard = defineAction({
  name: 'weight.dashboard',
  description: "Everything the Weight widget shows, in the owner's unit.",
  input: z.object({}),
  output: Dashboard,
  tool: false,
})

/**
 * A check (#1414, #1419): whether a weigh-in is saved for the owner's today, as one flat answer a
 * rule can ask about now. Never the weight.
 */
export const todayCheck = defineAction({
  name: 'weight.today',
  label: "Today's weigh-in",
  description:
    "Whether a weigh-in is saved for the owner's today: logged is true or false, never the weight. A check an automation asks about now.",
  input: z.object({}),
  output: z.object({ logged: z.boolean() }),
  tool: false,
  check: true,
})

export const updated = defineEvent({
  topic: 'weight.updated',
  description: 'Sent when the weigh-ins change. Carries no weights.',
  payload: z.object({ at: z.iso.datetime(), count: z.number().int() }),
})

export const logged = defineEvent({
  topic: 'weight.logged',
  description:
    'Sent when a weigh-in is saved, for its day. Carries no weight: read it with weight.history.',
  payload: z.object({
    /** The day the weigh-in is for (YYYY-MM-DD, the owner's time zone). */
    day: z.iso.date(),
    /** It replaced that day's earlier weigh-in. */
    replaced: z.boolean(),
    at: z.iso.datetime(),
  }),
  retain: false,
})
