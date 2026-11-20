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
  scene: { glyph: 'frame' },
  keywords: ['progress photo', 'body', 'inspiration', 'pose'],
  // The portal master (ADR-0025): no nudges or automations shipped; reads are auto and writes
  // ask, until the owner says otherwise. The appearance check's wants (#686) ship off: it asks
  // nothing until the owner switches it on, sets its hours and has given consent.
  master: defineMaster({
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
    }),
  }),
})
