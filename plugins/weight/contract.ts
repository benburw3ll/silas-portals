// Weight's public contract: what its widget, the assistant and HTTP callers see. No server code
// here, so the widget imports it too. Names are public: once released, renaming an action or
// event needs an alias. Weights are in the owner's unit (the profile's units.weight).
import { defineAction, defineEvent } from '@silas/sdk'
import { z } from 'zod'

export const Unit = z.enum(['kg', 'lb'])
const Day = z.iso.date()

export const WeightPoint = z.object({ date: Day, weight: z.number() })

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
  lastBeforeRange: WeightPoint.optional(),
  /** Each weigh-in, up to 90 of them. */
  entries: z.array(WeightPoint).optional(),
  /** Instead of entries, over 90 weigh-ins: Monday-based weeks. */
  weeklyAvg: z.array(z.object({ weekOf: Day, avg: z.number(), n: z.number().int() })).optional(),
})

export const history = defineAction({
  name: 'weight.history',
  description:
    'Weight log (daily scale weigh-ins): entries and stats (start, end, change, min, max, average) for a date range; defaults to the last 30 days. Use for any question about body weight, trend or progress.',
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
    'Weight log: record a weigh-in in the owner\'s unit ("weighed 182.4 this morning", "log 181"). Defaults to today; an existing entry for that date is replaced and its old value returned. A new reading for a day that has one replaces it without asking; say in the answer what it replaced.',
  input: z.object({
    weight: z.number().describe("The weight, in the owner's unit."),
    date: Day.optional().describe('Day of the weigh-in (YYYY-MM-DD), default today.'),
  }),
  output: z.object({
    unit: Unit,
    saved: WeightPoint,
    replaced: z.number().optional(),
  }),
  mutates: true,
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
