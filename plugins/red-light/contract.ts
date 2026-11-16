// Red Light's public contract: what its widget, the assistant and HTTP callers see. No server
// code here, so the widget imports it too. Names are public: once released, renaming an action
// or event needs an alias. It counts red lights and changes nothing outside itself (#491).
import { defineAction, defineEvent, EventId } from '@silas/sdk'
import { z } from 'zod'

/** A day's bulb in the week's string: warm (dodged, no red), red (red time) or grey (nothing). */
export const Bulb = z.enum(['warm', 'red', 'grey'])
export type Bulb = z.infer<typeof Bulb>

const Count = z.int().min(0)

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
  /** Monday to Sunday; `spark` marks a day with a fix made without a hint. */
  bulbs: z.array(z.object({ day: z.iso.date(), bulb: Bulb, spark: z.boolean() })).length(7),
  /** Finished weeks with every bulb warm or grey and at least three warm. */
  cleanWeeks: Count,
  /** Whether any lock nudge has been counted yet: until then the portal shows nothing. */
  anyRuns: z.boolean(),
  /**
   * Now, whatever the week asked: whether a light is red, since when, and whether a lock run is
   * open to hint at. `portals` is filled only once the owner asked for a hint.
   */
  red: z
    .object({
      since: z.iso.datetime(),
      open: z.boolean(),
      hinted: z.boolean(),
      portals: z.array(EventId),
    })
    .nullable(),
  at: z.iso.datetime(),
})
export type Score = z.infer<typeof Score>

export const score = defineAction({
  name: 'red-light.score',
  label: 'Show the score',
  description:
    "The red-light score for a week: lights dodged, fixed and given up, the fastest fix, red minutes against the week before, the week's seven bulbs and the clean weeks so far, and whether a light is red now. Call it when the owner asks how the red lights are going.",
  input: z.object({
    week: z.iso
      .date()
      .optional()
      .describe('Any day of the week to score, as YYYY-MM-DD; this week when left out'),
  }),
  output: Score,
})

export const hint = defineAction({
  name: 'red-light.hint',
  label: 'Show a hint',
  description:
    "Reveals which portal's goal turned the light red, and marks the open red-light run as hinted, so its fix earns no spark. Call it only when the owner asks for a hint while a light is red.",
  input: z.object({}),
  output: z.object({
    /** The portals of the open lock runs; empty when none is open. */
    portals: z.array(EventId),
  }),
  mutates: true,
})

/** For the portal's own widget: something changed, so it loads the score again. */
export const updated = defineEvent({
  topic: 'red-light.updated',
  description: 'Sent when Red Light records a run or a light turns red or back, with the time.',
  payload: z.object({ at: z.iso.datetime() }),
})
