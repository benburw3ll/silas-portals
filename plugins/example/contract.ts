// The example plugin's public contract: what widgets, the assistant and HTTP callers see.
// No server code here, so a widget UI can import it.
import { defineAction, defineEvent } from '@widgetbutler/sdk'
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
  description: 'Converts a weight between kilograms and pounds.',
  input: z.object({
    value: z.number().describe('The weight to convert.'),
    from: z.enum(['kg', 'lb']),
    to: z.enum(['kg', 'lb']),
  }),
  output: z.object({ value: z.number(), unit: z.enum(['kg', 'lb']) }),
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
