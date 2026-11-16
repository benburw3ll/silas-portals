// Presence's public contract: what its widget and HTTP callers see. No server code here, so the
// widget imports it too. A sense (ADR-0036): no action is a tool for Silas until #112 lands, and
// no action, event or log holds a device's address, only ids, counts, switches and times.
import { defineAction, defineEvent } from '@silas/sdk'
import { z } from 'zod'

/** Minutes with no sighting before the owner counts as away: rides out a sleeping phone. */
export const DEFAULT_AWAY_AFTER_MINUTES = 12
export const AwayAfterMinutes = z.int().min(1).max(180)

export const Status = z.object({
  home: z.boolean().describe('True while a named device has been seen; false before the first.'),
  since: z.iso.datetime().nullable().describe('When it became so; null before the first sighting.'),
  paused: z.boolean(),
  awayAfterMinutes: AwayAfterMinutes,
  /** The one step the owner takes while no device is named (#206); null once one is. */
  setup: z.string().nullable(),
})
export type Status = z.output<typeof Status>

/** What a table keeps, as a count and its oldest and newest times: never a value. */
const Held = z.object({
  count: z.int().min(0),
  oldest: z.iso.datetime().nullable(),
  newest: z.iso.datetime().nullable(),
})

/** How many of the newest arrivals and departures `presence.kept` lists. */
export const MAX_RECENT = 20

export const Kept = z.object({
  sightings: Held,
  changes: Held,
  /** The newest arrivals and departures themselves (ADR-0036 decision 4), newest first. */
  recent: z
    .array(z.object({ kind: z.enum(['arrived', 'left']), at: z.iso.datetime() }))
    .max(MAX_RECENT),
})
export type Kept = z.output<typeof Kept>

export const status = defineAction({
  name: 'presence.status',
  label: 'Show whether the owner is home',
  description:
    'Whether the owner is home or away, since when, and whether the portal is paused. For the widget and other portals.',
  input: z.object({}),
  output: Status,
  tool: false,
})

export const kept = defineAction({
  name: 'presence.kept',
  label: 'Show what is kept',
  description:
    "What the portal keeps: the sightings and the arrivals and departures, as counts and their oldest and newest times. The owner's view only.",
  input: z.object({}),
  output: Kept,
  tool: false,
  automatable: false,
})

export const forget = defineAction({
  name: 'presence.forget',
  label: 'Delete everything',
  description:
    "Deletes every sighting and every arrival and departure, and drops the home state from the bus. Keeps the devices and the settings. The owner's only.",
  input: z.object({}),
  output: Kept,
  mutates: true,
  tool: false,
  automatable: false,
})

export const setPaused = defineAction({
  name: 'presence.setPaused',
  label: 'Pause or resume',
  description:
    "Pauses the portal (nothing is looked for, kept or sent) or resumes it. The owner's only.",
  input: z.object({ paused: z.boolean().describe('True to pause, false to resume.') }),
  output: Status,
  mutates: true,
  tool: false,
  automatable: false,
})

export const setSettings = defineAction({
  name: 'presence.setSettings',
  label: 'Change the away time',
  description:
    "Sets how many minutes with no sighting count as away (default 12). The owner's only.",
  input: z.object({
    awayAfterMinutes: AwayAfterMinutes.describe('Minutes with no sighting before away, 1 to 180.'),
  }),
  output: Status,
  mutates: true,
  tool: false,
  automatable: false,
})

/** For the portal's own widget: something it shows changed. A time only; not retained. */
export const updated = defineEvent({
  topic: 'presence.updated',
  description: 'Sent when the home state or what is kept changes, so the widget reads it again.',
  payload: z.object({ at: z.iso.datetime() }),
  retain: false,
})

/** A named event (ADR-0026): a named device was seen after the owner was away. */
export const arrived = defineEvent({
  topic: 'presence.arrived',
  description: 'Sent when the owner comes home: a named device was seen after being away.',
  payload: z.object({ at: z.iso.datetime() }),
  retain: false,
})

/** A named event (ADR-0026): no named device was seen for the away time. */
export const left = defineEvent({
  topic: 'presence.left',
  description: 'Sent when the owner has left: no named device was seen for the away time.',
  payload: z.object({ at: z.iso.datetime() }),
  retain: false,
})

/**
 * Home or away and since when, retained: an automation's `latest` condition reads it, such as
 * `{ latest: 'presence.state', path: 'home', op: 'eq', value: true }`. "Delete everything"
 * drops it from the bus.
 */
export const state = defineEvent({
  topic: 'presence.state',
  description: 'Whether the owner is home, and since when; kept for automations and widgets.',
  payload: z.object({ home: z.boolean(), since: z.iso.datetime() }),
})
