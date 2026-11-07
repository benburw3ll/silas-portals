// The events core itself publishes (ADR-0026), all in one place: a manifest may list them in
// `listens`, a listener may run on them, and an automation's trigger may name them (#109). Each
// is a named event (ids, numbers, switches, enums and times only), like a portal's.
import { defineEvent, EventId, type EventContract } from '@silas/sdk'
import { z } from 'zod'

/**
 * A button on an alert was pressed and answered (#109): which alert and which button, never the
 * alert's key or any text. Not retained: it is news, not state.
 */
export const ALERT_ANSWERED = defineEvent({
  topic: 'core.alertAnswered',
  description: "A button on an alert was pressed and answered: the alert's name and the button.",
  payload: z.object({ alert: EventId, button: EventId, at: z.iso.datetime() }),
  retain: false,
})

/** Every event core publishes. */
export const CORE_EVENT_CONTRACTS: readonly EventContract[] = [ALERT_ANSWERED]

/** Core's event by its topic. */
export const coreEvent = (topic: string): EventContract | undefined =>
  CORE_EVENT_CONTRACTS.find((e) => e.topic === topic)
