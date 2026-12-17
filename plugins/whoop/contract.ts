// WHOOP's public contract: what its widget, the assistant and HTTP callers see. No server code
// here, so the widget imports it too. Names are public: once released, renaming an action or
// event needs an alias.
//
// The snapshot keeps v0.1's data\whoop\latest.json shape and field names exactly, so the
// assistant reads the same thing it did through v0.1's whoop_data tool.
import { defineAction, defineEvent, EventId } from '@silas/sdk'
import { z } from 'zod'

const num = z.number().nullable()
const text = z.string().nullable()
/** WHOOP's cycle ids are numbers; strings are accepted in case v2 changes that. */
const id = z.union([z.number(), z.string()]).nullable()

export const Recovery = z.object({
  score: num,
  hrv_ms: num,
  resting_hr: num,
  spo2: num,
  skin_temp_c: num,
  score_state: text,
  cycle_id: id,
  created_at: text,
})

export const Strain = z.object({
  day_strain: num,
  kilojoule: num,
  avg_hr: num,
  max_hr: num,
  cycle_start: text,
  cycle_end: text,
  score_state: text,
})

/** One day of the 7-day history; a day with no cycle has nulls. */
export const HistoryDay = z.object({
  /** The local date the cycle started on, at sleep onset: WHOOP's chart's day, as v0.1 dated it. */
  date: z.iso.date(),
  weekday: z.string(),
  cycle_id: id,
  recovery: num,
  strain: num,
  hrv_ms: num,
  resting_hr: num,
  /**
   * The day the owner woke into from the cycle's night: its local start plus 12 hours (#1296).
   * Only a day with a cycle has one, and none in a snapshot stored before it was added.
   */
  day: z.iso.date().optional(),
})

export const Sleep = z.object({
  performance_pct: num,
  hours_slept: num,
  efficiency_pct: num,
  respiratory_rate: num,
  start: text,
  end: text,
  score_state: text,
  /**
   * The cycle the sleep opens, which WHOOP scores that cycle's recovery from. None in a snapshot
   * stored before it was added.
   */
  cycle_id: id.optional(),
})

/** A time of day, "23:42". */
const Clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)

/**
 * The time the owner falls asleep, averaged over the 7 nights ending on the newest one. A night is
 * a WHOOP cycle, which starts at sleep onset, so a nap never counts.
 */
export const Bedtime = z.object({
  /** "23:42", on the clock of wherever each night was spent; null with no night to average. */
  average: Clock.nullable(),
  /** How many nights the average is over: under 7 when WHOOP is missing some. */
  nights: z.number().int().min(0).max(7),
})
export type Bedtime = z.infer<typeof Bedtime>

/** WHOOP's API v2 has no stress data, which the snapshot says so the assistant can explain. */
export const Stress = z.object({ available: z.literal(false), score: z.null(), note: z.string() })

export const Data = z.object({
  status: z.literal('ok'),
  updated_at: z.string(),
  recovery: Recovery,
  strain: Strain,
  history: z.array(HistoryDay),
  stress: Stress,
  sleep: Sleep,
  /** None in a snapshot stored before it was added. */
  bedtime: Bedtime.optional(),
})
export type Data = z.infer<typeof Data>

export const Snapshot = z.discriminatedUnion('status', [
  Data,
  z.object({ status: z.literal('not_connected'), updated_at: z.string() }),
  z.object({
    status: z.enum(['error', 'reauth_needed']),
    error: z.string(),
    error_at: z.string(),
    /** The last good snapshot, shown while WHOOP can't be reached. */
    last_good: Data.optional(),
  }),
])
export type Snapshot = z.infer<typeof Snapshot>

export const data = defineAction({
  name: 'whoop.data',
  description:
    'WHOOP widget: latest recovery %, HRV, resting heart rate, day strain, sleep (hours, performance, efficiency), the 7-day average time the owner falls asleep (bedtime) and the last 7 days. Use for recovery, strain, sleep, bedtime or HRV questions.',
  input: z.object({}),
  output: z.intersection(z.object({ ok: z.literal(true) }), Snapshot),
})

/** A day's recovery, strain and sleep as whoop.days gives it; each null when WHOOP has none. */
export const DayScores = z.object({
  date: z.iso.date(),
  /** Recovery score, 0-100. */
  recovery: num,
  /** Day strain, 0-21. */
  strain: num,
  /** Hours slept, as a decimal (7.5 is 7 h 30 min). */
  sleepHours: num,
  /** Sleep performance, 0-100. */
  sleepPct: num,
})

export const days = defineAction({
  name: 'whoop.days',
  description:
    "The days WHOOP has kept, one row a day from `from` to `to`: recovery %, day strain, hours slept and sleep performance %, each null when WHOOP has none. Read from what WHOOP stored, never fetched; for another portal's calendar.",
  input: z.object({
    from: z.iso.date().describe('First day, inclusive (YYYY-MM-DD)'),
    to: z.iso.date().describe('Last day, inclusive (YYYY-MM-DD)'),
  }),
  output: z.object({
    /** The days kept in the range, oldest first; a day WHOOP has nothing for is left out. */
    days: z.array(DayScores),
  }),
  tool: false,
})

/** When the owner fell asleep one night, by the day they woke into from it. */
export const Night = z.object({ date: z.iso.date(), bedtime: Clock })

export const bedtimes = defineAction({
  name: 'whoop.bedtimes',
  description:
    "The owner's bedtime over time: the average time they fell asleep in each of the last weeks, how many minutes earlier the newest week is than the one before, and the last 14 nights one by one. Use for progress on going to bed earlier, a bedtime trend, or when they fell asleep on a given night.",
  input: z.object({
    weeks: z
      .int()
      .min(2)
      .max(52)
      .default(8)
      .describe('How many weeks back, 7 nights each, ending on the newest night'),
  }),
  output: z.object({
    /** Oldest first, each 7 days; a week with no night is left out. */
    weeks: z.array(
      z.object({ from: z.iso.date(), to: z.iso.date(), average: Clock, nights: z.int() }),
    ),
    /**
     * Minutes earlier the newest week's average is than the week's before; negative when later,
     * null until both have 3 nights.
     */
    minutesEarlier: z.int().nullable(),
    /** The nights of the last 14 days, oldest first, each on the day woken into. */
    nights: z.array(Night),
    /** The first night kept; null with none. */
    keptSince: z.iso.date().nullable(),
  }),
})

export const Dashboard = z.object({
  /** What the widget shows; null before the first fetch. */
  snapshot: Snapshot.nullable(),
  /** Where the snapshot came from: core's own fetch, or v0.1's file before the cutover. */
  source: z.enum(['v0.1', 'core']).nullable(),
  /** False when a sign-in is needed: no tokens, or WHOOP refused them. */
  connected: z.boolean(),
  /** The bedtimes the body's trend draws, oldest first: 12 weeks, and the week that leads in. */
  nights: z.array(Night),
})

export const dashboard = defineAction({
  name: 'whoop.dashboard',
  description: "The WHOOP widget's data: the snapshot and whether WHOOP is connected.",
  input: z.object({}),
  output: Dashboard,
  tool: false,
})

export const refresh = defineAction({
  name: 'whoop.refresh',
  description: 'Fetches from WHOOP now instead of waiting for the next 15-minute refresh.',
  input: z.object({}),
  output: Dashboard,
  mutates: true,
  tool: false,
})

export const connect = defineAction({
  name: 'whoop.connect',
  // Only the hub's own windows: a paired screen never signs in, connects or unpairs (#75).
  hubOnly: true,
  description:
    'Signs in to WHOOP in the browser and stores the tokens. Waits up to 10 minutes for the sign-in.',
  input: z.object({}),
  output: z.object({ connected: z.boolean(), message: z.string() }),
  mutates: true,
  // A browser sign-in, for the owner alone (#109).
  automatable: false,
  tool: false,
  timeoutMs: 11 * 60_000,
})

export const updated = defineEvent({
  topic: 'whoop.updated',
  description: 'Sent when the snapshot changes: a fetch, an import or a sign-in.',
  payload: z.object({ at: z.iso.datetime(), status: z.string() }),
})

export const recoveryScored = defineEvent({
  topic: 'whoop.recoveryScored',
  description:
    'Sent once when a fetch finds a newly scored recovery, usually soon after waking. Carries the cycle id, never the score: whoop.data has it.',
  payload: z.object({
    /** WHOOP's cycle id, as whoop.data gives it. */
    cycleId: EventId,
    /** When WHOOP made the recovery, if it says; else when the fetch found it. */
    at: z.iso.datetime(),
  }),
  retain: false,
})
