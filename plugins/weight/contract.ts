// Weight's public contract: what its widget, the assistant and HTTP callers see. No server code
// here, so the widget imports it too. Names are public: once released, renaming an action or
// event needs an alias. Weights are in the owner's unit (the profile's units.weight).
import { defineAction, defineEvent } from '@widgetbutler/sdk'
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
  weeklyAvg: z
    .array(z.object({ weekOf: Day, avg: z.number(), n: z.number().int() }))
    .optional(),
})

export const history = defineAction({
  name: 'weight.history',
  description:
    'Weight widget (daily scale weigh-ins): entries and stats (start, end, change, min, max, average) for a date range; defaults to the last 30 days. Use for any question about body weight, trend or progress.',
  input: z.object({
    from: Day.optional().describe('First day, inclusive (YYYY-MM-DD).'),
    to: Day.optional().describe("Last day, inclusive (YYYY-MM-DD); default today."),
  }),
  output: History,
})

export const log = defineAction({
  name: 'weight.log',
  description:
    'Weight widget: record a weigh-in in the owner\'s unit ("weighed 182.4 this morning", "log 181"). Defaults to today; an existing entry for that date is replaced and its old value returned.',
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

/** Whether the plugin's export, rendered from its table, matches v0.1's file (shadow mode). */
export const Parity = z.object({
  state: z.enum(['match', 'differs', 'missing']),
  /** Up to 20 days whose line differs; empty when only the layout differs. */
  days: z.array(Day),
  checkedAt: z.iso.datetime(),
})

const Delta = z.object({ delta: z.number(), from: WeightPoint }).nullable()

export const Dashboard = z.object({
  unit: Unit,
  mode: z.enum(['shadow', 'write']),
  /** Shadow mode only. */
  parity: Parity.nullable(),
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
  description: 'Sent when the weigh-ins change (a log or a re-import). Carries no weights.',
  payload: z.object({ at: z.iso.datetime(), count: z.number().int() }),
})
