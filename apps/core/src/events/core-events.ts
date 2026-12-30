// The events core itself publishes (ADR-0026), all in one place: a manifest may list them in
// `listens`, a listener may run on them, and an automation's trigger may name them (#109). Each
// is a named event (ids, numbers, switches, enums and times only), like a portal's.
import { defineEvent, EventId, type EventContract } from '@silas/sdk'
import { z } from 'zod'
import { BeltOrder, Gate, Kept, Slots } from '../layout/settings.ts'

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
  description: "The desktop scene's settings changed: the gate, belt, slots and kept bodies.",
  payload: z.strictObject({
    gate: Gate,
    belt: z.strictObject({ order: BeltOrder }),
    slots: Slots,
    // The portals whose bodies are kept open beside the console (#700): ids of portals that are
    // on, like the belt's order and the slots' views, so a listener learns no more than which.
    kept: Kept,
    at: z.iso.datetime(),
  }),
  retain: true,
})

/**
 * A portal's glance view changed (#388, ADR-0030): the portal's "<id>.updated" dropped the view's
 * cached payload. Ids and a time only, never the payload: the scene page hears it and fetches the
 * bounded projection. Retained. Only a `scene` token hears it (events.ts `listenedTopics`); it is
 * left out of CORE_EVENT_CONTRACTS, so no portal, listener or automation can name it and learn when
 * another portal's widget data changed (ADR-0026).
 */
export const GLANCE_CHANGED = defineEvent({
  topic: 'core.glanceChanged',
  description: "A portal's glance view changed: the portal, the view and when.",
  payload: z.object({ portal: EventId, view: EventId, at: z.iso.datetime() }),
  retain: true,
})

/**
 * A nudge's three events (#145, ADR-0033), for tracking (#146) and a portal that keeps a score.
 * The nudge's and its portal's names, the nudge's own day and whether its lock was on (its ladder
 * has a lock step and the owner switched the lock on): never its text or a room. A run's key only
 * for an owner goal's run (ADR-0094), whose key is the goal's id (GOAL_KEY, an EventId), so a
 * score keeps each goal apart; any other run's key may hold anything and never goes out. Not
 * retained: each is news.
 */
const nudgeFields = {
  nudge: EventId,
  portal: EventId,
  day: z.iso.date(),
  lock: z.boolean(),
  key: EventId.optional(),
}

export const NUDGE_STARTED = defineEvent({
  topic: 'core.nudgeStarted',
  description: "A nudge's first step ran: the nudge, its portal, its day and whether it locks.",
  payload: z.object({ ...nudgeFields, at: z.iso.datetime() }),
  retain: false,
})

export const NUDGE_ENDED = defineEvent({
  topic: 'core.nudgeEnded',
  description:
    'A nudge ended: acted, dismissed or expired, by its event, a button, its window, a switch or its own portal (`quiet` only on runs from before ADR-0066), after how many seconds, and how many of them a lock held the lights.',
  payload: z.object({
    ...nudgeFields,
    outcome: z.enum(['acted', 'dismissed', 'expired']),
    by: z.enum(['event', 'button', 'window', 'quiet', 'off', 'portal']),
    seconds: z.int().min(0),
    /** Seconds a lock held the lights in the run (#685): 0 when none did. */
    lockedSeconds: z.int().min(0),
    at: z.iso.datetime(),
  }),
  retain: false,
})

export const NUDGE_DODGED = defineEvent({
  topic: 'core.nudgeDodged',
  description: "A nudge's want was already met when its time came, so it never started.",
  payload: z.object({ ...nudgeFields, at: z.iso.datetime() }),
  retain: false,
})

/**
 * The lock rules were paused or resumed (ADR-0097): the switch as it is now and when it changed.
 * Nothing else: no rule, no light and not who changed it. Not retained: it is news, and a portal
 * that shows the pause reads it from core.
 */
export const LOCK_PAUSE_CHANGED = defineEvent({
  topic: 'core.lockPauseChanged',
  description:
    'The lock rules were paused or resumed: whether they are paused now, and when it changed.',
  payload: z.object({ paused: z.boolean(), at: z.iso.datetime() }),
  retain: false,
})

/** Every event core publishes that portals, listeners and automations may name. */
export const CORE_EVENT_CONTRACTS: readonly EventContract[] = [
  ALERT_ANSWERED,
  SCENE_CHANGED,
  NUDGE_STARTED,
  NUDGE_ENDED,
  NUDGE_DODGED,
  LOCK_PAUSE_CHANGED,
]

/** Core's event by its topic. */
export const coreEvent = (topic: string): EventContract | undefined =>
  CORE_EVENT_CONTRACTS.find((e) => e.topic === topic)
