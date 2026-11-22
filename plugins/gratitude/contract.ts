// Gratitude's public contract: what its widget, the assistant and HTTP callers see. No server
// code here, so the widget imports it too. Names are public: once released, renaming an action
// or event needs an alias. Journal text is personal: it goes to the widget, the assistant and
// (bounded) to the reflection, never to logs.
import { defineAction, defineEvent } from '@silas/sdk'
import { z } from 'zod'

const Day = z.iso.date()
const Slot = z.number().int().min(1).max(3)

export const Entry = z.object({ date: Day, number: Slot, text: z.string() })

/** v0.1's reflection: a headline, three lists and an optional note. */
export const Reflection = z.object({
  headline: z.string(),
  going_for_you: z.array(z.string()),
  patterns_to_be_proud_of: z.array(z.string()),
  suggestions: z.array(z.string()),
  note: z.string().optional(),
})

export const SavedReflection = z.object({
  date: Day,
  savedAt: z.iso.datetime(),
  /** How many entries it was based on. */
  count: z.number().int(),
  reflection: Reflection,
})

export const entries = defineAction({
  name: 'gratitude.entries',
  description:
    'Gratitude journal: gratitude entries for a date range (default the last 14 days) plus the latest AI reflection.',
  input: z.object({
    from: Day.optional().describe('First day (YYYY-MM-DD).'),
    to: Day.optional().describe('Last day (YYYY-MM-DD); default today.'),
  }),
  output: z.object({
    range: z.object({ from: Day, to: Day }),
    entries: z.array(Entry),
    latestReflection: SavedReflection.nullable(),
  }),
})

export const add = defineAction({
  name: 'gratitude.add',
  // What the owner reads where a call waits for their OK (the desktop prompt's plan, #976).
  label: 'Save a gratitude entry',
  description:
    'Gratitude journal: save a gratitude journal entry for today ("grateful for ...", "add to my gratitude ..."). Up to 3 per day; it fills the next free slot. Pass number 1-3 only to replace that slot. Save the owner\'s words as they said them, lightly cleaned up.',
  input: z.object({
    text: z.string().min(1).max(2000).describe('The entry.'),
    number: Slot.optional().describe(
      'The slot to replace, 1-3; leave it out to fill the next free one.',
    ),
  }),
  output: z.object({ saved: Entry, replaced: z.string().optional() }),
  mutates: true,
})

export const today = defineAction({
  name: 'gratitude.today',
  description: "Everything the Gratitude widget shows for the owner's today.",
  input: z.object({}),
  output: z.object({
    today: Day,
    /** When the owner's next day starts, for the countdown. */
    nextDayAt: z.iso.datetime(),
    /** Today's entries by slot; null where nothing is saved. */
    slots: z.tuple([z.string().nullable(), z.string().nullable(), z.string().nullable()]),
    prompts: z.tuple([z.string(), z.string(), z.string()]),
    /** Whether the prompts were written for today, rather than the defaults. */
    promptsForToday: z.boolean(),
    tracker: z.object({
      lists: z.number().int(),
      things: z.number().int(),
      full: z.number().int(),
      streak: z.number().int(),
    }),
    reflection: SavedReflection.nullable(),
    updatedAt: z.iso.datetime(),
  }),
  tool: false,
})

export const pastDay = defineAction({
  name: 'gratitude.pastDay',
  description: 'A random earlier day of the journal, for the widget.',
  input: z.object({}),
  output: z.object({
    day: z.object({ date: Day, items: z.array(Entry) }).nullable(),
  }),
  tool: false,
})

export const reflect = defineAction({
  name: 'gratitude.reflect',
  description:
    'Asks Claude for a reflection on the journal so far. Spends real money, within the AI caps.',
  input: z.object({}),
  output: SavedReflection,
  // It calls Claude itself, so the assistant (Claude already) never calls it as a tool.
  tool: false,
  mutates: true,
  timeoutMs: 120_000,
})

export const updated = defineEvent({
  topic: 'gratitude.updated',
  description: 'Sent when the journal, its prompts or its reflection change. Carries no text.',
  payload: z.object({ at: z.iso.datetime() }),
})

export const added = defineEvent({
  topic: 'gratitude.added',
  description:
    "Sent when an entry is saved in one of today's three slots, with how many are filled. Carries no text.",
  payload: z.object({
    day: Day,
    slot: Slot,
    /** It replaced what the slot held. */
    replaced: z.boolean(),
    /** Today's filled slots, 1 to 3: 3 means today's list is full. */
    filled: z.number().int().min(1).max(3),
    at: z.iso.datetime(),
  }),
  retain: false,
})
