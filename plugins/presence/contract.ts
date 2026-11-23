// Presence's public contract: what its widget and HTTP callers see. No server code here, so the
// widget imports it too. A sense (ADR-0036): one action is a tool for Silas, presence.status
// (home or away, the owner's yes in #1083), and no action, event or log holds a device's address,
// only ids, counts, switches and times.
import { defineAction, defineEvent, EventId } from '@silas/sdk'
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
  /** The last location fix (#509): one at most. */
  fix: Held,
  /**
   * The newest arrivals and departures themselves (ADR-0036 decision 4), newest first: home and
   * away, and a named place's (with its id).
   */
  recent: z
    .array(
      z.object({
        kind: z.enum(['arrived', 'left', 'atPlace', 'leftPlace']),
        at: z.iso.datetime(),
        placeId: z.string().nullable(),
      }),
    )
    .max(MAX_RECENT),
})
export type Kept = z.output<typeof Kept>

export const status = defineAction({
  name: 'presence.status',
  label: 'Show whether the owner is home',
  description:
    'Whether the owner is home or away, since when, and whether the portal is paused. For Silas, the widget and other portals: no place, coordinate or device.',
  input: z.object({}),
  output: Status,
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
  risk: 'delete',
  label: 'Delete everything',
  description:
    "Deletes every sighting, every arrival and departure and the last location fix, and drops the home state from the bus. Keeps the devices, the places and the settings. The owner's only.",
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

/** A place's radius in metres: 50 to 5000, 150 by default. */
export const RadiusM = z.int().min(50).max(5000)
export const DEFAULT_RADIUS_M = 150
export const MAX_PLACES = 50
export const Latitude = z.number().min(-90).max(90)
export const Longitude = z.number().min(-180).max(180)

/** One of the owner's named places (#509): the owner's settings, shown only to the owner. */
export const Place = z.object({
  id: z.string(),
  label: z.string().min(1).max(40),
  lat: Latitude,
  lon: Longitude,
  radiusM: RadiusM,
  home: z.boolean(),
})
export type Place = z.output<typeof Place>

export const Places = z.object({ places: z.array(Place).max(MAX_PLACES) })

export const places = defineAction({
  name: 'presence.places',
  label: 'Show the places',
  description:
    "The owner's named places, each with its label, centre, radius and whether it counts as home. The owner's view only.",
  input: z.object({}),
  output: Places,
  tool: false,
  automatable: false,
})

export const savePlace = defineAction({
  name: 'presence.savePlace',
  label: 'Save a place',
  description:
    "Adds a named place, or changes one by its id: a label, a centre and a radius in metres, and whether it counts as home. The owner's only.",
  input: z.object({
    id: z.string().max(64).nullable().default(null).describe('The place to change; null to add.'),
    label: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .describe('What the owner calls it, 1 to 40 characters.'),
    lat: Latitude.describe('The centre: latitude in degrees.'),
    lon: Longitude.describe('The centre: longitude in degrees.'),
    radiusM: RadiusM.default(DEFAULT_RADIUS_M).describe('The radius in metres, 50 to 5000.'),
    home: z.boolean().default(false).describe('Being there counts as home.'),
  }),
  output: Places,
  mutates: true,
  tool: false,
  automatable: false,
})

export const deletePlace = defineAction({
  name: 'presence.deletePlace',
  risk: 'delete',
  label: 'Delete a place',
  description:
    "Deletes one of the owner's named places; its arrivals and departures stay until they age out or everything is deleted. The owner's only.",
  input: z.object({ id: z.string().max(64).describe('The place to delete.') }),
  output: Places,
  mutates: true,
  tool: false,
  automatable: false,
})

/**
 * A location fix the owner shared over Telegram (#509), handed over by core's own code alone
 * (internal, ADR-0036 decision 6). Answers whether it was kept (not while paused or with no
 * place named) and the place it fell in: an id only, never a label or a coordinate.
 */
export const fix = defineAction({
  name: 'presence.fix',
  label: 'Take a location fix',
  description:
    "Takes a location the owner shared and answers the named place it is in, if any. Core's own code calls it.",
  input: z.object({
    lat: Latitude.describe('Latitude in degrees.'),
    lon: Longitude.describe('Longitude in degrees.'),
    accuracyM: z
      .number()
      .min(0)
      .max(100_000)
      .optional()
      .describe('How far off it may be, in metres.'),
    live: z.boolean().describe('A live share (its updates follow), not a single one.'),
    at: z.iso.datetime().describe('When it was taken.'),
  }),
  output: z.object({ kept: z.boolean(), placeId: z.string().nullable() }),
  mutates: true,
  internal: true,
})

/** A named event (ADR-0026): the owner entered a named place. Its id only, never its label. */
export const atPlace = defineEvent({
  topic: 'presence.atPlace',
  description: 'Sent when a shared location enters one of the named places: its id and when.',
  payload: z.object({ placeId: EventId, at: z.iso.datetime() }),
  retain: false,
})

/** A named event (ADR-0026): the owner left a named place. */
export const leftPlace = defineEvent({
  topic: 'presence.leftPlace',
  description: 'Sent when a shared location leaves one of the named places: its id and when.',
  payload: z.object({ placeId: EventId, at: z.iso.datetime() }),
  retain: false,
})
