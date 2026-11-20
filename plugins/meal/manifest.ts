import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'
import { z } from 'zod'

export const manifest = defineManifest({
  id: 'meal',
  name: 'Meal',
  version: '0.1.0',
  description:
    "A coach's meal plan as a list of foods, the daily checklist, supplement and medication pins, and adherence.",
  apiVersion: SDK_API_VERSION,
  // The orb's dish and the day's next check (#388): plugins/meal/glance.ts builds it.
  scene: { glyph: 'dish', glance: [{ id: 'next', label: 'Next check', shape: 'due' }] },
  keywords: [
    'food',
    'eat',
    'ate',
    'eaten',
    'breakfast',
    'lunch',
    'dinner',
    'snack',
    'diet',
    'supplement',
    'medication',
    'meds',
    'pill',
    'checklist',
  ],
  // The portal master (ADR-0025): a reminder time with no goal set and its nudge (#782), shipped
  // off; reads are auto and writes ask, until the owner says otherwise.
  // One question when a portal used most days goes quiet (#513).
  master: defineMaster({
    wants: z.object({
      remindAt: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
        .nullable()
        .default(null)
        .describe('Say what is still unticked at'),
      remindOptional: z.boolean().default(false).describe('Include optional foods in the reminder'),
    }),
    nudges: [
      // The text comes from the portal at send time (knows.nudgeText, #780): the foods and pins
      // still unticked on the run's day; `text` is its fallback. Once at the time set, again 90
      // minutes later while something is still unticked, and the run ends at 120.
      {
        name: 'meal.unticked',
        title: 'Still unticked',
        description:
          "Texts what is still unticked on the day's plan at the time you set; nothing on a complete or ended day.",
        text: "Something on today's plan is still unticked. /meal shows what is left; /check <food> ticks it.",
        startAt: { want: 'remindAt' },
        resolveOn: { topic: 'meal.checked', want: 'remindAt' },
        ladder: [
          { kind: 'message', afterMinutes: 0 },
          { kind: 'message', afterMinutes: 90 },
        ],
        window: 120,
      },
    ],
    // Its outcomes count (#146): acted, snoozed, dismissed, ignored or dodged, by day and hour.
    learns: { memory: false, outcomes: ['meal.unticked'], quiet: true },
  }),
})
