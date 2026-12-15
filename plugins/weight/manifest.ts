import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'
import { z } from 'zod'

export const manifest = defineManifest({
  id: 'weight',
  name: 'Weight',
  version: '0.1.0',
  description:
    'Daily scale weigh-ins: current weight and its changes, the 7-day average against a goal weight, the daily trend, weekly averages and a logging streak.',
  apiVersion: SDK_API_VERSION,
  sizes: { compact: { width: 380 }, wide: { width: 656, height: 760 }, tile: 1 },
  // The orb's scale and the 30-day trend (#388): plugins/weight/glance.ts builds it. The
  // Weigh-in and goal tile is a card (ADR-0032) the owner picks for a slot; it fills none by
  // default.
  scene: {
    glyph: 'scale',
    glance: [
      {
        id: 'trend',
        label: '30-day trend',
        shape: 'graph',
        empty: 'Log a weigh-in to start the trend',
      },
      { id: 'goal', label: 'Weigh-in and goal', shape: 'card' },
    ],
  },
  keywords: ['weigh', 'weigh in', 'scale', 'kg', 'lb', 'lbs', 'pounds', 'kilos', 'goal weight'],
  // The portal master (ADR-0025): a weigh-in time with no goal set, and its lock nudge (#490,
  // ADR-0033), shipped off; reads are auto and writes ask, until the owner says otherwise.
  master: defineMaster({
    // The data catalog (#106). Its weights are in pounds, a known exception to ADR-0020's units,
    // so the table's entry names no unit; its copy on the shared timeline (#105) is in kg.
    knows: {
      data: [
        {
          name: 'weight.weight',
          kind: 'metric',
          about: "The day's weigh-in, in kg",
          unit: 'kg',
          granularity: 'day',
          class: 'health',
          readBy: [],
        },
        {
          name: 'weight.logged',
          kind: 'event',
          about: 'A weigh-in saved, at the time it was saved; no value',
          unit: 'count',
          granularity: 'moment',
          class: 'health',
          readBy: [],
          notice: { label: 'weigh-ins', rhythm: true },
        },
        {
          name: 'weight_entries',
          kind: 'table',
          about: 'Weigh-ins, one per owner day, in pounds',
          granularity: 'day',
          class: 'health',
          readBy: ['weight.history', 'weight.log', 'weight.dashboard', 'weight.today'],
        },
        {
          name: 'weight_goal',
          kind: 'table',
          about: 'The goal weight, in pounds, with the 7-day average when it was set',
          granularity: 'latest',
          class: 'health',
          readBy: ['weight.history', 'weight.setGoal', 'weight.dashboard'],
        },
      ],
    },
    wants: z.object({
      weighInBy: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
        .nullable()
        .default(null)
        .describe('Weigh in by'),
    }),
    nudges: [
      // The room goes red first; the message that names it comes 45 minutes later.
      {
        name: 'weight.weighIn',
        title: 'Weigh-in',
        description: 'Locks a room’s lights from the weigh-in time until the day has a weigh-in.',
        // The number is an example: /weight (#680) takes the owner's own.
        text: 'Time for **the weigh-in**. Send `weight 80.0` with your number.',
        startAt: { want: 'weighInBy' },
        resolveOn: { topic: 'weight.logged', want: 'weighInBy' },
        ladder: [
          { kind: 'lock', afterMinutes: 0 },
          { kind: 'message', afterMinutes: 45 },
        ],
        window: 'untilDayEnd',
      },
    ],
    // Its outcomes count (#146): acted, snoozed, dismissed, ignored or dodged, by day and hour.
    learns: { memory: false, outcomes: ['weight.weighIn'], quiet: true },
  }),
})
