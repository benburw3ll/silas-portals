// Money's public contract: what its widget, the assistant and HTTP callers see. No server code
// here, so the widget imports it too. Names are public: once released, renaming an action or
// event needs an alias. Nothing here adds cash in: only the owner's own Telegram message does
// (ADR-0096), so no action mutates.
import { defineAction, defineEvent, EventId } from '@silas/sdk'
import { z } from 'zod'

/**
 * - `sent`: the money site has it.
 * - `waiting`: the site didn't answer, or refused it; the owner can try it again.
 * - `undone`: taken back off the site.
 */
export const EntryState = z.enum(['sent', 'waiting', 'undone'])
export type EntryState = z.infer<typeof EntryState>

/** One amount the owner sent. */
export const Entry = z.object({
  id: z.uuid(),
  /** Whole US cents. */
  cents: z.int().min(1),
  /** The owner's day it counts on. */
  day: z.iso.date(),
  state: EntryState,
  at: z.iso.datetime(),
})
export type Entry = z.infer<typeof Entry>

export const Recent = z.object({
  /** Newest first. */
  entries: z.array(Entry),
  /** This month's sent amounts in whole US cents, from Telegram alone, not the site's own total. */
  monthCents: z.int().min(0),
  today: z.iso.date(),
})
export type Recent = z.infer<typeof Recent>

export const recent = defineAction({
  name: 'money.recent',
  label: 'Show the cash in sent',
  description:
    "The last cash-in amounts the owner sent from Telegram to their money site, in US cents, newest first, each sent, waiting or undone, with this month's sum of them. Call it when the owner asks whether an amount went through or what cash in they sent. It can't add one: the owner does that by sending only the amount, like $250.",
  input: z.object({
    limit: z.int().min(1).max(50).default(20).describe('How many amounts to list at most.'),
  }),
  output: Recent,
})

/** For the portal's own widget, which then asks again. */
export const updated = defineEvent({
  topic: 'money.updated',
  description: 'Sent when an amount is sent, waits or is undone.',
  payload: z.object({ at: z.iso.datetime() }),
})

/** A named event (ADR-0026): that one was added, never how much. */
export const cashAdded = defineEvent({
  topic: 'money.cashAdded',
  description: 'Sent when the money site has taken a cash-in amount; it never carries the amount.',
  payload: z.object({ id: EventId, day: z.iso.date(), at: z.iso.datetime() }),
  retain: false,
})
