// The example plugin's public contract: what widgets, the assistant and HTTP callers see.
// No server code here, so a widget UI can import it.
import { defineAction, defineEvent } from '@silas/sdk'
import { z } from 'zod'

export const echo = defineAction({
  name: 'example.echo',
  description: 'Sends the given text back, repeated a number of times. For testing the API.',
  input: z.object({
    text: z.string().min(1).max(200).describe('The text to send back.'),
    times: z.number().int().min(1).max(5).default(1).describe('How many times to repeat it.'),
  }),
  output: z.object({ text: z.string() }),
})

export const convert = defineAction({
  name: 'example.convert',
  description:
    'Converts a weight between kilograms and pounds, either way, and returns the value with its unit.',
  input: z.object({
    value: z.number().describe('The weight to convert.'),
    from: z.enum(['kg', 'lb']).describe('The unit the weight is in.'),
    to: z.enum(['kg', 'lb']).describe('The unit to convert it to.'),
  }),
  output: z.object({ value: z.number(), unit: z.enum(['kg', 'lb']) }),
})

export const ask = defineAction({
  name: 'example.ask',
  description: 'Asks Claude Haiku a short question. Spends real money, within the AI caps.',
  // Trimmed first, so a blank question is refused before it spends an AI call.
  input: z.object({ question: z.string().trim().min(1).max(500) }),
  output: z.object({ answer: z.string(), usd: z.number() }),
  // An AI call is no use as a tool for the assistant, which is already Claude.
  tool: false,
  timeoutMs: 120_000,
})

export const addNote = defineAction({
  name: 'example.addNote',
  label: 'Add a note',
  description: 'Saves a short note in the example table. For testing plugin storage.',
  input: z.object({ text: z.string().min(1).max(200).describe('The note.') }),
  output: z.object({ id: z.number().int() }),
  mutates: true,
})

export const Note = z.object({
  id: z.number().int(),
  text: z.string(),
  createdAt: z.iso.datetime(),
})

export const listNotes = defineAction({
  name: 'example.notes',
  description: 'The notes saved with example_addNote, newest first, as many as the limit asks.',
  input: z.object({ limit: z.number().int().min(1).max(50).default(10).describe('How many.') }),
  output: z.object({ notes: z.array(Note) }),
})

/** The latest echo, for a widget that shows it. */
export const echoed = defineEvent({
  topic: 'example.echoed',
  description: 'Sent after each echo, with the length of the echoed text.',
  payload: z.object({ length: z.number().int(), at: z.iso.datetime() }),
})

export const heartbeat = defineEvent({
  topic: 'example.heartbeat',
  description: 'Sent by the heartbeat job.',
  payload: z.object({ at: z.iso.datetime() }),
  retain: false,
})

export const nudge = defineAction({
  name: 'example.nudge',
  description: 'Raises the example alert for a key, or ends it (ADR-0015). For testing alerts.',
  input: z.object({
    key: z.string().min(1).max(40).describe('Which reminder, such as "demo".'),
    done: z.boolean().default(false).describe('End the alert instead of raising it.'),
  }),
  output: z.object({ status: z.string() }),
  tool: false,
})

// Stand-ins for a lights portal's cue, lock and unlock (#145), for core's nudge tests only: they
// record their calls (server/lights.ts) and change nothing. Writes, shipped `ask` like any.
const Room = z.string().min(1).max(64).describe("A room's id.")
const LockKey = z.string().min(1).max(128).describe("The lock's key.")

export const fakeCue = defineAction({
  name: 'example.fakeCue',
  description: 'Records a cue for a room and changes nothing. For testing nudges.',
  input: z.object({ room: Room, strength: z.enum(['short', 'long']) }),
  output: z.object({ cued: z.boolean() }),
  mutates: true,
  tool: false,
})

export const fakeLock = defineAction({
  name: 'example.fakeLock',
  description: 'Records a lock of a room and changes nothing. For testing nudges.',
  input: z.object({
    room: Room,
    key: LockKey,
    fadeMinutes: z.int().min(0).max(60),
    colour: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  }),
  output: z.object({ locked: z.boolean() }),
  mutates: true,
  tool: false,
})

export const fakeUnlock = defineAction({
  name: 'example.fakeUnlock',
  description: 'Records the end of a lock and changes nothing. For testing nudges.',
  input: z.object({ key: LockKey }),
  output: z.object({ released: z.boolean() }),
  mutates: true,
  tool: false,
})
