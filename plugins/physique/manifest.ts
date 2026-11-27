import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'
import { z } from 'zod'

/** A time of day want, "HH:MM", with no goal by default. */
const timeOfDay = (what: string) =>
  z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .default(null)
    .describe(what)

export const manifest = defineManifest({
  id: 'physique',
  name: 'Physique',
  version: '0.1.0',
  description: 'Progress photo check-ins with an AI review and scores, plus an inspiration board.',
  apiVersion: SDK_API_VERSION,
  // Wide: the check-in beside Progress, from a 640 px body.
  sizes: { compact: { width: 380 }, wide: { width: 680, height: 800 }, tile: 1 },
  // Its own line view (#942): the trend in numbers on the console's tile and the Portals page,
  // falling back to the daily line's words before there is a trend.
  scene: { glyph: 'figure', glance: [{ id: 'line', label: 'Body trend', shape: 'line' }] },
  keywords: [
    'progress photo',
    'body',
    'inspiration',
    'pose',
    'progress',
    'body change',
    'appearance',
    'grooming',
  ],
  // Weight's history, for each week's average weight in body change over time (#942), through
  // core only; when Weight is off, the check-ins' own weights are used.
  uses: ['weight.history'],
  // The portal master (ADR-0025): no nudges or automations shipped; reads are auto and writes
  // ask, until the owner says otherwise. The appearance check's wants (#686) ship off: it asks
  // nothing until the owner switches it on and sets its hours.
  master: defineMaster({
    knows: {
      catalog: [
        'Check-ins: progress photos, an optional weight, a note, and scores by category once judged.',
        'Weekly progress: each week’s average weight and newest scores, and the 1, 4 and 12-week changes.',
        'A weekly read of what changed in the photos against earlier check-ins, at most one a week.',
        'Appearance checks: scores, what the judge saw, what to do next with a YouTube how-to search.',
      ],
    },
    wants: z.object({
      appearanceCheck: z
        .boolean()
        .default(false)
        .describe('Ask for an appearance photo once a week'),
      appearanceFrom: timeOfDay('Appearance check from'),
      appearanceUntil: timeOfDay('Appearance check until'),
      appearanceAnswerMinutes: z
        .int()
        .min(5)
        .max(120)
        .nullable()
        .default(null)
        .describe('Minutes to answer an appearance check (30 when unset)'),
      // The weekly check-in's day (#682): a photo captioned only "physique" is the check-in on it
      // and candid on any other day. Unset, every such photo is a check-in, as before.
      checkInDay: z
        .enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])
        .nullable()
        .default(null)
        .describe('Check-in day'),
    }),
  }),
})
