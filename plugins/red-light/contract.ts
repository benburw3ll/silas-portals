// Red Light's public contract: what its widget, the assistant and HTTP callers see. No server
// code here, so the widget imports it too. Names are public: once released, renaming an action
// or event needs an alias. It counts red lights (#491) and drafts lock rules the owner types
// (ADR-0037); its hint action went with the puzzle (#588).
import {
  defineAction,
  defineEvent,
  EventId,
  GOAL_KEY,
  MAX_NAME_LENGTH,
  QUALIFIED_NAME,
} from '@silas/sdk'
import { z } from 'zod'

/** A day's bulb in a calendar week's string, for a caller that asks for a `week`. */
export const Bulb = z.enum(['warm', 'red', 'grey'])
export type Bulb = z.infer<typeof Bulb>

const Count = z.int().min(0)

/** What a record week is measured by: the week's dodged or fixed lights. */
export const RecordMeasure = z.enum(['dodged', 'fixed'])
export type RecordMeasure = z.infer<typeof RecordMeasure>

/**
 * How a red light went, in the words every screen and Silas use. Dodged: the goal was done before
 * its time, so no light went red. Late: done after the light went red (stored as `fixed`). Failed:
 * never done, the run was dismissed or ran out (stored as `gave_up`, and a run whose end was lost).
 * The stored values keep their names.
 */
export const Outcome = z.enum(['dodged', 'late', 'failed'])
export type Outcome = z.infer<typeof Outcome>

/**
 * One day of the strip: its worst outcome (failed, then late, then dodged), `red` while a light
 * the day's run holds is red now, `none` when nothing was due.
 */
export const DayMark = z.enum(['dodged', 'late', 'failed', 'red', 'none'])
export type DayMark = z.infer<typeof DayMark>

const Counts = z.object({ dodged: Count, late: Count, failed: Count })

/**
 * The key of an owner goal's run (ADR-0094: an `ownerGoals` nudge, such as To-do's Daily items,
 * runs once per goal, each with its key). Absent for a nudge's own run, which has none.
 */
const GoalKey = EventId.optional()

/** An open run: its nudge and, for a goal's run, the goal's key, to name it by core's view. */
export const OpenRun = z.object({ nudge: EventId, key: GoalKey })
export type OpenRun = z.infer<typeof OpenRun>

/** A calendar week's numbers and the older all-time names: only for a caller that sends `week`. */
const WeekScore = z.object({
  /** The week's Monday, in the owner's days. */
  week: z.iso.date(),
  dodged: Count,
  fixed: Count,
  gaveUp: Count,
  /** The quickest fix's seconds that week; null with no fix. */
  fastestFixSeconds: Count.nullable(),
  /** Red minutes that week and the seven days before its Monday. */
  redMinutes: Count,
  lastWeekRedMinutes: Count,
  /** Monday to Sunday. */
  bulbs: z.array(z.object({ day: z.iso.date(), bulb: Bulb })).length(7),
  fixedAllTime: Count,
  dodgedAllTime: Count,
  fastestFixEverSeconds: Count.nullable(),
  cleanWeeks: Count,
  longRed: Count,
  recordWeek: z.object({ week: z.iso.date(), measure: RecordMeasure, count: Count }).nullable(),
})

export const Score = z.object({
  /** The rolling period every number in `last7` counts: today and the six days before. */
  period: z.object({ from: z.iso.date(), to: z.iso.date() }),
  /** The three outcomes in the period, by each run's own day. */
  last7: Counts.extend({
    /** Runs no light was held in: outside the three, shown quietly when not zero. */
    unlit: Count,
    /**
     * How long the light was red in the period's late runs, in seconds: the middle one, the
     * quickest and the longest. Null with no late run.
     */
    lateSeconds: z.object({ typical: Count, fastest: Count, longest: Count }).nullable(),
  }),
  /** The same three for the seven days before the period, to compare against. */
  previous7: Counts,
  /** The last 14 days, oldest first, ending today. */
  days: z.array(z.object({ day: z.iso.date(), mark: DayMark })).length(14),
  /**
   * The newest ended runs, newest first, whatever the period: the day, the goal's nudge (and its
   * goal's key for an owner goal's run), how it went and how long the light was red (null for a
   * dodge, and for a run whose end was lost).
   */
  recent: z
    .array(
      z.object({
        day: z.iso.date(),
        nudge: EventId,
        key: GoalKey,
        outcome: Outcome,
        redSeconds: Count.nullable(),
      }),
    )
    .max(10),
  /** Since the first run. */
  allTime: Counts.extend({
    /** The quickest late run's red seconds ever; null with none. */
    fastestLateSeconds: Count.nullable(),
    /** Lights that stayed red over 4 hours: a plain count, never a warning. */
    longRed: Count,
    /** Finished calendar weeks with no late or failed day and at least three dodged days. */
    cleanWeeks: Count,
    /**
     * The calendar week with the most dodged lights (`RECORD_MEASURE` on the server): its Monday,
     * the measure and its count; the earliest on a tie; null until a week has one.
     */
    recordWeek: z.object({ week: z.iso.date(), measure: RecordMeasure, count: Count }).nullable(),
  }),
  /** Whether any lock nudge has been counted yet: until then the portal shows nothing. */
  anyRuns: z.boolean(),
  /**
   * Now: whether a light is red, since when, whether a lock run is open, and the open runs'
   * nudge names, so the widget can name each goal. A light held with no run open (`open: false`,
   * no nudges) is the owner's own rule holding it (#1418), never a goal overdue. `runs` names
   * each open run by its nudge and goal key (#1476): two goals of one nudge are two runs.
   */
  red: z
    .object({
      since: z.iso.datetime(),
      open: z.boolean(),
      nudges: z.array(EventId),
      runs: z.array(OpenRun).optional(),
    })
    .nullable(),
  /**
   * The open runs' nudge names while no light is held (#673): goals whose time passed with no
   * lock holding a light, shown as overdue, never as a red light. [] while a light is red.
   */
  overdue: z.array(EventId),
  /** The same open runs one by one, by nudge and goal key (#1476). [] while a light is red. */
  overdueRuns: z.array(OpenRun).optional(),
  /**
   * The pause of every lock rule (ADR-0097): since when, or null while the rules apply. While it
   * is on no light turns red and no run is counted. Core keeps the switch: this is what it said
   * when the score was read, and null too when core couldn't be asked.
   */
  paused: z.object({ since: z.iso.datetime() }).nullable(),
  at: z.iso.datetime(),
  /** Present only when the caller sent `week`: the calendar week's numbers, as before. */
  ...WeekScore.partial().shape,
})
export type Score = z.infer<typeof Score>
export type WeekScore = z.infer<typeof WeekScore>

export const score = defineAction({
  name: 'red-light.score',
  label: 'Show the score',
  description:
    'How the red lights went in the last 7 days (today and the six days before): dodged (the goal was done before its time, so no light went red), late (done after the light went red, with how long it was red) and failed (never done), against the 7 days before, with each of the last 14 days, the newest runs, the all-time counts, whether a light is red now, and whether the red lights are paused (paused, with since when: no light turns red and nothing is counted until the owner resumes them). Call it when the owner asks how the red lights are going or whether they are paused, and say dodged, late and failed, with the period.',
  input: z.object({
    week: z.iso
      .date()
      .optional()
      .describe(
        'Only for one calendar week: any day of it, as YYYY-MM-DD, adds that Monday-to-Sunday week. Leave it out for the last 7 days.',
      ),
  }),
  output: Score,
})

/** For the portal's own widget: something changed, so it loads the score again. */
export const updated = defineEvent({
  topic: 'red-light.updated',
  description: 'Sent when Red Light records a run or a light turns red or back, with the time.',
  payload: z.object({ at: z.iso.datetime() }),
})

/**
 * A goal a rule can use, as the widget read it: its nudge and its name from core's nudge list, or
 * a Daily item from To-do (ADR-0094), whose rule is an owner goal of that nudge keyed by the item.
 */
export const RuleGoal = z.object({
  nudge: z.string().regex(QUALIFIED_NAME).max(MAX_NAME_LENGTH),
  goal: z.string().trim().min(1).max(80),
  key: z.string().regex(GOAL_KEY).optional(),
})

/**
 * Drafts a lock rule for the bulb the owner picked from a line he typed (ADR-0037 decisions 1 and
 * 3): the bulb must be in `hue.lights` and show colour, then one capped AI call can only pick a
 * goal and a time from the lists, and the box shows what was understood. It changes nothing: the
 * owner's Set rule click calls core's `nudges.setLight`, which checks every value again. The typed
 * line is never kept or logged.
 */
export const draftRule = defineAction({
  name: 'red-light.draftRule',
  label: 'Draft a lock rule',
  description:
    'Reads a typed line such as "Example Goal by 10:00" as a goal and a time for the picked bulb, for the owner to set with a click; it changes nothing.',
  input: z.object({
    text: z.string().trim().min(1).max(200),
    goals: z.array(RuleGoal).max(60),
    /** The bulb the owner picked: a bridge light id from `hue.lights`. */
    light: z.string().regex(/^\d{1,4}$/),
  }),
  output: z.object({
    /** What was understood, or null with the plain reason in `line`. */
    rule: z.object({ nudge: z.string(), time: z.string(), key: z.string().optional() }).nullable(),
    line: z.string(),
  }),
  // It writes nothing now, but it spends AI: kept a write so `may` and the audit still bound it.
  mutates: true,
  tool: false,
  automatable: false,
})
