import { defineManifest, defineMaster, SDK_API_VERSION } from '@silas/sdk'
import { z } from 'zod'

export const manifest = defineManifest({
  id: 'example',
  name: 'Example',
  version: '0.1.0',
  description: 'A fixture plugin that exercises the SDK. Loaded only in dev and tests.',
  apiVersion: SDK_API_VERSION,
  sizes: { compact: { width: 340 }, wide: { width: 656, height: 760 }, tile: 1 },
  devOnly: true,
  // One glance view of each shape (#388), for the tests; their payloads are in server/glance.ts.
  // `tally` is a card (ADR-0032): no payload, the widget's own `cards.tally` draws it in a slot.
  scene: {
    glyph: 'generic',
    glance: [
      { id: 'today', label: 'Notes today', shape: 'line' },
      { id: 'picture', label: 'An invented picture', shape: 'still' },
      {
        id: 'week',
        label: 'Notes this week',
        shape: 'graph',
        empty: 'Add a note to start the week',
      },
      { id: 'next', label: 'Next chore', shape: 'due' },
      { id: 'tally', label: 'Tally', shape: 'card' },
    ],
  },
  // The SDK's showcase of a portal master (ADR-0025): every section, everything shipped off or
  // "no goal". The owner's values live in the home's settings, never here.
  master: defineMaster({
    knows: {
      catalog: ['Notes are short lines of text, newest first'],
      // The data catalog (#106): one entry per table. Echo and convert keep nothing, so they name
      // the general entry, as a tool that returns only general state does.
      data: [
        {
          name: 'example_notes',
          kind: 'table',
          about: 'Short test notes, newest first',
          granularity: 'moment',
          class: 'general',
          readBy: ['example.notes', 'example.addNote', 'example.echo', 'example.convert'],
        },
      ],
    },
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
      noteBy: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
        .nullable()
        .default(null)
        .describe('A note written by this time of day'),
    }),
    watches: [],
    nudges: [
      {
        name: 'example.evening',
        title: 'An evening note',
        checkIn: { label: 'Echo a note', command: 'echo' },
      },
      // A dev-only nudge for core's tests (#145, ADR-0033): a lock ladder that holds a room from
      // `noteBy` until a note is written; resolved by an echo once `met` says the day has one.
      {
        name: 'example.noteDue',
        title: 'A note is due',
        description: 'Holds a room until a note is written.',
        text: 'Time to write **a note**.',
        startAt: { want: 'noteBy' },
        resolveOn: { topic: 'example.echoed', want: 'noteBy' },
        ladder: [
          { kind: 'lock', afterMinutes: 0 },
          { kind: 'message', afterMinutes: 45 },
        ],
      },
    ],
    may: { 'example.echo': 'auto', 'example.addNote': 'ask', 'example.nudge': 'never' },
    learns: { memory: false, outcomes: ['example.evening'], quiet: true },
  }),
})
