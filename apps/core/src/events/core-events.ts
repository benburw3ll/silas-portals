// The events core itself publishes (ADR-0026), all in one place: a manifest may list them in
// `listens`, a listener may run on them, and an automation's trigger may name them (#109). Each
// is a named event (ids, numbers, switches, enums and times only), like a portal's.
import { defineEvent, EventId, type EventContract } from '@silas/sdk'
import { z } from 'zod'
import { BeltOrder, Focus, Gate, MAX_BELT, SceneMode, Slots } from '../layout/settings.ts'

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

/**
 * The desktop scene's settings changed (#387, ADR-0030): the whole scene as a reader gets it, so
 * the scene window follows a change made in the hub without a restart. Ids, numbers, enums and
 * the time only (the monitor is the shell's hashed key, a view its id): no name, no portal data.
 * Nested, unlike a portal's named event, because the ADR sends the scene whole. Retained, so a
 * scene window that subscribes late gets the current state; the `scene` scope may subscribe to
 * it (listenedTopics in http/routes/events.ts).
 */
export const SCENE_CHANGED = defineEvent({
  topic: 'core.sceneChanged',
  description: "The desktop scene's settings changed: the mode, gate, belt, slots and focus.",
  payload: z.strictObject({
    mode: SceneMode,
    gate: Gate,
    belt: z.strictObject({ limit: z.number().int().min(1).max(MAX_BELT), order: BeltOrder }),
    slots: Slots,
    focus: Focus,
    at: z.iso.datetime(),
  }),
  retain: true,
})

/** Every event core publishes. */
export const CORE_EVENT_CONTRACTS: readonly EventContract[] = [ALERT_ANSWERED, SCENE_CHANGED]

/** Core's event by its topic. */
export const coreEvent = (topic: string): EventContract | undefined =>
  CORE_EVENT_CONTRACTS.find((e) => e.topic === topic)
