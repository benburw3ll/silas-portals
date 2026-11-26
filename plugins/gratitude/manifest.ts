import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'
import { z } from 'zod'

export const manifest = defineManifest({
  id: 'gratitude',
  name: 'Gratitude',
  version: '0.1.0',
  description:
    'A daily gratitude journal: three entries a day with AI-written prompts, and an AI reflection on the journey so far.',
  apiVersion: SDK_API_VERSION,
  sizes: { compact: { width: 380 }, wide: { width: 656, height: 760 }, tile: 1 },
  scene: { glyph: 'jar' },
  keywords: ['grateful', 'thankful', 'journal'],
  // The portal master (ADR-0025): an entry time with no goal set, and its lock nudge (#490,
  // ADR-0033), shipped off; reads are auto and writes ask, until the owner says otherwise.
  master: defineMaster({
    wants: z.object({
      entryBy: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
        .nullable()
        .default(null)
        .describe('Write an entry by'),
    }),
    nudges: [
      // The room goes red first; the message that names it comes 45 minutes later.
      {
        name: 'gratitude.entry',
        title: 'Gratitude entry',
        description: 'Locks a room’s lights from the entry time until the day has an entry.',
        text: 'Time for **a gratitude entry**.',
        startAt: { want: 'entryBy' },
        resolveOn: { topic: 'gratitude.added', want: 'entryBy' },
        ladder: [
          { kind: 'lock', afterMinutes: 0 },
          { kind: 'message', afterMinutes: 45 },
        ],
        window: 'untilDayEnd',
      },
    ],
    // Its outcomes count (#146): acted, snoozed, dismissed, ignored or dodged, by day and hour.
    learns: { memory: false, outcomes: ['gratitude.entry'], quiet: true },
  }),
})
