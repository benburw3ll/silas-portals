// Red Light's public contract: what its widget, the assistant and HTTP callers see. No server
// code here, so the widget imports it too. Names are public: once released, renaming an action
// or event needs an alias. It counts red lights (#491) and drafts lock rules the owner types
// (ADR-0037); its hint action went with the puzzle (#588).
import { defineAction, defineEvent, EventId, MAX_NAME_LENGTH, QUALIFIED_NAME } from '@silas/sdk'
import { z } from 'zod'

/** A day's bulb in the week's string: warm (dodged, no red), red (red time) or grey (nothing). */
export const Bulb = z.enum(['warm', 'red', 'grey'])
export type Bulb = z.infer<typeof Bulb>

const Count = z.int().min(0)

/** What a record week is measured by: the week's dodged or fixed lights. */
export const RecordMeasure = z.enum(['dodged', 'fixed'])
export type RecordMeasure = z.infer<typeof RecordMeasure>

export const Score = z.object({
  /** The week's Monday, in the owner's days. */
  week: z.iso.date(),
  dodged: Count,
  fixed: Count,
  gaveUp: Count,
  /** The quickest fix's seconds this week; null with no fix. */
  fastestFixSeconds: Count.nullable(),
  /** Red minutes this week and the seven days before its Monday: lower is better. */
  redMinutes: Count,
  lastWeekRedMinutes: Count,
  /** Monday to Sunday. */
  bulbs: z.array(z.object({ day: z.iso.date(), bulb: Bulb })).length(7),
  /** Finished weeks with every bulb warm or grey and at least three warm. */
  cleanWeeks: Count,
  /** Whether any lock nudge has been counted yet: until then the portal shows nothing. */
  anyRuns: z.boolean(),
  /** All time, whatever the week asked (#588): lights turned off (fixed) and dodged. */
  fixedAllTime: Count,
  dodgedAllTime: Count,
  /** Lights that stayed red over 4 hours, all time: a plain count, never a warning. */
  longRed: Count,
  /** The quickest fix's seconds ever; null with no fix. */
  fastestFixEverSeconds: Count.nullable(),
  /**
   * The best week so far by one measure (`RECORD_MEASURE` on the server; dodged lights today):
   * its Monday, the measure and its count; the earliest on a tie; null until a week has one.
   */
  recordWeek: z.object({ week: z.iso.date(), measure: RecordMeasure, count: Count }).nullable(),
  /**
   * Now, whatever the week asked: whether a light is red, since when, whether a lock run is open,
   * and the open runs' nudge names, so the widget can name each goal.
   */
  red: z
    .object({
      since: z.iso.datetime(),
      open: z.boolean(),
      nudges: z.array(EventId),
    })
    .nullable(),
  /**
   * The open runs' nudge names while no light is held (#673): goals whose time passed with no
   * lock holding a light, shown as overdue, never as a red light. [] while a light is red.
   */
  overdue: z.array(EventId),
  at: z.iso.datetime(),
})
export type Score = z.infer<typeof Score>

export const score = defineAction({
  name: 'red-light.score',
  label: 'Show the score',
  description:
    "The red-light score for a week: lights dodged, fixed and given up, the fastest fix, red minutes against the week before, the week's seven bulbs, the clean weeks, the all-time counts and the record week, and whether a light is red now. Call it when the owner asks how the red lights are going.",
  input: z.object({
    week: z.iso
      .date()
      .optional()
      .describe('Any day of the week to score, as YYYY-MM-DD; this week when left out'),
  }),
  output: Score,
})

/** For the portal's own widget: something changed, so it loads the score again. */
export const updated = defineEvent({
  topic: 'red-light.updated',
  description: 'Sent when Red Light records a run or a light turns red or back, with the time.',
  payload: z.object({ at: z.iso.datetime() }),
})

/** A goal a rule can use, as the widget read it from core's nudge list: its nudge and its name. */
export const RuleGoal = z.object({
  nudge: z.string().regex(QUALIFIED_NAME).max(MAX_NAME_LENGTH),
  goal: z.string().trim().min(1).max(80),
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
    goals: z.array(RuleGoal).max(20),
    /** The bulb the owner picked: a bridge light id from `hue.lights`. */
    light: z.string().regex(/^\d{1,4}$/),
  }),
  output: z.object({
    /** What was understood, or null with the plain reason in `line`. */
    rule: z.object({ nudge: z.string(), time: z.string() }).nullable(),
    line: z.string(),
  }),
  // It writes nothing now, but it spends AI: kept a write so `may` and the audit still bound it.
  mutates: true,
  tool: false,
  automatable: false,
})
