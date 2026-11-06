import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'
import { z } from 'zod'

export const manifest = defineManifest({
  id: 'example',
  name: 'Example',
  version: '0.1.0',
  description: 'A fixture plugin that exercises the SDK. Loaded only in dev and tests.',
  apiVersion: SDK_API_VERSION,
  devOnly: true,
  // The SDK's showcase of a portal master (ADR-0025): every section, everything shipped off or
  // "no goal". The owner's values live in the home's settings, never here.
  master: defineMaster({
    knows: { catalog: ['Notes are short lines of text, newest first'] },
    wants: z.object({
      notesPerDay: z.int().min(1).max(50).nullable().default(null).describe('Notes a day'),
      quietAfter: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
        .nullable()
        .default(null)
        .describe('No notes after this time of day'),
      shortNotes: z.boolean().default(false).describe('Keep notes short'),
      tone: z.enum(['plain', 'cheerful']).nullable().default(null).describe('The notes’ tone'),
    }),
    watches: [],
    nudges: [
      {
        name: 'example.evening',
        title: 'An evening note',
        checkIn: { label: 'Echo a note', command: 'echo' },
      },
    ],
    may: { 'example.echo': 'auto', 'example.addNote': 'ask', 'example.nudge': 'never' },
    learns: { memory: false, outcomes: ['example.evening'] },
  }),
})
