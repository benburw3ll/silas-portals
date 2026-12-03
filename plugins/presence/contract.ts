// Presence's public contract: what its widget and HTTP callers see. No server code here, so the
// widget imports it too. A sense (ADR-0036): one action is a tool for Silas, presence.status
// (home or away, the owner's yes in #1083), and no action, event or log holds a device's address,
// only ids, counts, switches and times. Find My (O45, ADR-0084) is at the end: the phone and the
// items, read through the helper, with every action the owner's alone.
import { defineAction, defineEvent, EventId } from '@silas/sdk'
import { z } from 'zod'

/** Minutes with no sighting before the owner counts as away: rides out a sleeping phone. */
export const DEFAULT_AWAY_AFTER_MINUTES = 12
export const AwayAfterMinutes = z.int().min(1).max(180)

/** An Apple sign-in Presence may hold for Find My (ADR-0084): one for the phone, one for the items. */
export const AppleAccount = z.enum(['phone', 'items'])
export type AppleAccount = z.output<typeof AppleAccount>

/**
 * A sign-in's state: `off` before the owner signs in, `signed_in` while a session is held, and
 * `reauth_needed` once Apple refused it (about every two months) until the owner signs in again.
 */
export const AppleState = z.enum(['off', 'signed_in', 'reauth_needed'])
export type AppleState = z.output<typeof AppleState>

export const Status = z.object({
  home: z.boolean().describe('True while a named device has been seen; false before the first.'),
  since: z.iso.datetime().nullable().describe('When it became so; null before the first sighting.'),
  paused: z.boolean(),
  awayAfterMinutes: AwayAfterMinutes,
  /** The one step the owner takes while no device is named (#206); null once one is. */
  setup: z.string().nullable(),
  /** Each Apple sign-in's state (ADR-0084): never the Apple ID, a device or a place. */
  apple: z
    .object({ phone: AppleState, items: AppleState })
    .describe('Whether each Apple sign-in for Find My is off, signed in or needs a new code.'),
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
  /** The items' last reports (ADR-0084): one per item at most, a day at most. */
  itemReports: Held,
  /** The items' arrivals at and departures from named places, kept 400 days. */
  itemChanges: Held,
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
    "Deletes every sighting, every arrival and departure, the last location fix and the items' reports and moves, and drops the home state from the bus. Keeps the devices, the places, the items, the sign-ins and the settings. The owner's only.",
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

/** Minutes between two pulls of the phone's location from Find Devices (ADR-0084 decision 9). */
export const FindMyMinutes = z.int().min(5).max(30)
export const DEFAULT_FIND_MY_MINUTES = 10
/** Minutes between two asks for the items' reports: never under 15 (ADR-0084 decision 9). */
export const ItemsMinutes = z.int().min(15).max(60)
export const DEFAULT_ITEMS_MINUTES = 20
/** Apple's id of a device in Find Devices: an opaque id, never shown. */
export const AppleDeviceId = z.string().min(1).max(200)

export const setSettings = defineAction({
  name: 'presence.setSettings',
  label: 'Change the settings',
  description:
    "Changes the settings it is given and leaves the rest: the minutes with no sighting that count as away (default 12), the minutes between Find My pulls for the phone (default 10) and the items (default 20), and which of the phone account's devices is the phone. The owner's only.",
  // A patch with no defaults: a field left out stays as it is.
  input: z.object({
    awayAfterMinutes: AwayAfterMinutes.optional().describe(
      'Minutes with no sighting before away, 1 to 180.',
    ),
    findMyMinutes: FindMyMinutes.optional().describe(
      "Minutes between pulls of the phone's location, 5 to 30.",
    ),
    itemsMinutes: ItemsMinutes.optional().describe(
      "Minutes between asks for the items' reports, 15 to 60.",
    ),
    phoneDeviceId: AppleDeviceId.nullable()
      .optional()
      .describe("Apple's id of the device that is the phone; null to pick none."),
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
  description:
    'Sent when a shared or pulled location enters one of the named places: its id and when.',
  payload: z.object({ placeId: EventId, at: z.iso.datetime() }),
  retain: false,
})

/** A named event (ADR-0026): the owner left a named place. */
export const leftPlace = defineEvent({
  topic: 'presence.leftPlace',
  description:
    'Sent when a shared or pulled location leaves one of the named places: its id and when.',
  payload: z.object({ placeId: EventId, at: z.iso.datetime() }),
  retain: false,
})

// Find My (O45, ADR-0084): the phone from iCloud's Find Devices and the items from the Find My
// network, through the helper. Every action below is the owner's alone, in the body: not a tool,
// not automatable, and Never in the portal master. No answer holds an Apple ID, a password, a
// code, a session, a key or a coordinate.

/** Why a sign-in step didn't work: an enum only, so nothing Apple said reaches an answer. */
export const SignInFailure = z.enum([
  /** Apple refused the Apple ID or the password. */
  'refused',
  /** Apple refused the code; the attempt stays, so the owner can type it again (three in all). */
  'bad_code',
  /**
   * The attempt is gone: the code came more than 10 minutes after it or with none, a third code
   * was refused, or the helper no longer holds it. The owner starts the sign-in again.
   */
  'expired',
  /** The helper isn't there: a dev run without SILAS_FINDMY_PYTHON. */
  'no_helper',
  /** Apple or the helper didn't answer in time, or answered with something else. */
  'no_answer',
  /** The pinned library can't do this sign-in yet (ADR-0084 decision 10); nothing was sent. */
  'unsupported',
])
export type SignInFailure = z.output<typeof SignInFailure>

export const appleSignIn = defineAction({
  name: 'presence.appleSignIn',
  label: 'Sign in to Apple',
  description:
    "Signs in to an Apple Account for Find My in two steps: the account, Apple ID and password first; then the account and the six-digit code Apple sent, with no password. Only the session is kept, never the password. The owner's only.",
  input: z.object({
    account: AppleAccount.describe('Which sign-in: the phone or the items.'),
    appleId: z
      .string()
      .trim()
      .min(3)
      .max(200)
      .optional()
      .describe('The Apple ID, on the first step only.'),
    password: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe('Its password, on the first step only; never kept.'),
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/)
      .optional()
      .describe('The six-digit code Apple sent, on the second step; the step needs nothing else.'),
  }),
  output: z.discriminatedUnion('status', [
    z.object({ status: z.literal('signed_in') }),
    z.object({
      status: z.literal('code_needed'),
      /** Where Apple sent the code: the account's devices, or a text message. */
      sentTo: z.enum(['device', 'sms']),
    }),
    z.object({ status: z.literal('failed'), reason: SignInFailure }),
  ]),
  mutates: true,
  tool: false,
  automatable: false,
  // Past the helper's own limit for a step (version, then sign-in or code), so it answers first.
  timeoutMs: 150_000,
})

export const appleSignOut = defineAction({
  name: 'presence.appleSignOut',
  label: 'Sign out of Apple',
  description:
    "Deletes one Apple sign-in's session; nothing is asked of Apple for it again until the owner signs in. The owner's only.",
  input: z.object({ account: AppleAccount.describe('Which sign-in: the phone or the items.') }),
  output: Status,
  mutates: true,
  tool: false,
  automatable: false,
})

export const MAX_APPLE_DEVICES = 50

/** A device Find Devices lists. Its name is outside text (ADR-0059): shown, never followed. */
export const AppleDevice = z.object({ id: AppleDeviceId, name: z.string().max(100) })
export type AppleDevice = z.output<typeof AppleDevice>

export const appleDevices = defineAction({
  name: 'presence.appleDevices',
  label: "List the phone account's devices",
  description:
    "Asks Find Devices for the phone account's devices, each by Apple's id and its name, so the owner can pick the phone. No location. The owner's only.",
  input: z.object({}),
  output: z.object({ devices: z.array(AppleDevice).max(MAX_APPLE_DEVICES) }),
  tool: false,
  automatable: false,
  // Past the helper's own 90 seconds for the list, so it answers first.
  timeoutMs: 120_000,
})

/** An arrival at or a departure from a named place, by the place's id. */
export const PlaceChange = z.object({
  kind: z.enum(['at', 'left']),
  placeId: z.string(),
  at: z.iso.datetime(),
})
export type PlaceChange = z.output<typeof PlaceChange>

/**
 * Why the last pull or ask failed, by its kind alone; null once one works. `apple-refused` is
 * never here: a refused session is deleted and the account reads `reauth_needed`.
 */
export const FindMyError = z.enum([
  'missing',
  'timeout',
  'exit',
  'bad-answer',
  'apple-failed',
  'unsupported',
])
export type FindMyError = z.output<typeof FindMyError>

/** What the body's Apple and Items cards read in one call: states, settings, ids and times. */
export const FindMy = z.object({
  /**
   * False when the helper isn't there (a dev run without SILAS_FINDMY_PYTHON). While paused the
   * helper is not asked, so this stays true.
   */
  helper: z.boolean(),
  phone: z.object({
    state: AppleState,
    /**
     * False while the pinned library can't sign this account in (ADR-0084 decision 10), and while
     * paused when the helper hasn't said since core started.
     */
    canSignIn: z.boolean(),
    /** The picked device, by Apple's id; null before the owner picks one. */
    deviceId: AppleDeviceId.nullable(),
    minutes: FindMyMinutes,
    /** The phone's newest arrival at or departure from a named place; null before the first. */
    last: PlaceChange.nullable(),
    /** When its last location was taken, while that is under a day old. */
    seenAt: z.iso.datetime().nullable(),
    /** When Find Devices was last asked; null before the first pull. */
    pulledAt: z.iso.datetime().nullable(),
    error: FindMyError.nullable(),
  }),
  items: z.object({
    state: AppleState,
    canSignIn: z.boolean(),
    minutes: ItemsMinutes,
    /** How many items have a key held. */
    keys: z.int().min(0),
    /** When the network was last asked; null before the first ask. */
    askedAt: z.iso.datetime().nullable(),
    error: FindMyError.nullable(),
  }),
})
export type FindMy = z.output<typeof FindMy>

export const findMy = defineAction({
  name: 'presence.findMy',
  label: 'Show Find My',
  description:
    "The Find My part of the portal for its body: each Apple sign-in's state, the picked device, the minutes between pulls, the phone's last place change and when each was last asked. No Apple ID, name or coordinate. While the portal is paused the helper is not asked: what it said before, else no sign-in. The owner's view only.",
  input: z.object({}),
  output: FindMy,
  tool: false,
  automatable: false,
})

/** Apple allows 32 items an account; Presence keeps as many. */
export const MAX_ITEMS = 32
/** The owner's name for an item, 1 to 40 characters. */
export const ItemLabel = z.string().trim().min(1).max(40)

export const Item = z.object({
  id: z.string(),
  label: z.string(),
  /** Its newest arrival at or departure from a named place; null before the first. */
  last: PlaceChange.nullable(),
  /** When its last report was made, while that is under a day old. */
  reportedAt: z.iso.datetime().nullable(),
  /** Whether a key is held for it, so the network is asked about it. */
  hasKey: z.boolean(),
})
export type Item = z.output<typeof Item>

export const Items = z.object({ items: z.array(Item).max(MAX_ITEMS) })
export type Items = z.output<typeof Items>

export const items = defineAction({
  name: 'presence.items',
  label: 'Show the items',
  description:
    "The owner's Find My items, each with its label, its last arrival at or departure from a named place by the place's id, and when it last reported. Never a coordinate. The owner's view only.",
  input: z.object({}),
  output: Items,
  tool: false,
  automatable: false,
})

export const renameItem = defineAction({
  name: 'presence.renameItem',
  label: 'Rename an item',
  description: "Changes what the owner calls one item. The owner's only.",
  input: z.object({
    id: z.string().max(64).describe('The item to rename.'),
    label: ItemLabel.describe('What the owner calls it, 1 to 40 characters.'),
  }),
  output: Items,
  mutates: true,
  tool: false,
  automatable: false,
})

export const removeItem = defineAction({
  name: 'presence.removeItem',
  risk: 'delete',
  label: 'Remove an item',
  description:
    "Removes one item: its row, its last report, its arrivals and departures, and its key. The owner's only.",
  input: z.object({ id: z.string().max(64).describe('The item to remove.') }),
  output: Items,
  mutates: true,
  tool: false,
  automatable: false,
})

/** Standard base64 of `min` to `max` bytes. Checked without Buffer: the body builds these too. */
const base64Of = (min: number, max: number) =>
  z
    .string()
    .max(Math.ceil(max / 3) * 4)
    .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/)
    .refine((s) => {
      const bytes = (s.length / 4) * 3 - (s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0)
      return bytes >= min && bytes <= max
    })

/**
 * One item's key material, as the body reads it from the exporter's item plist (ADR-0084
 * decision 8) and as the secret `presence.item-keys` holds it. Every field is checked: this is
 * the only way a key gets in.
 */
export const ItemKey = z.object({
  /** The P-224 private key: the last 28 bytes of the plist's `privateKey.key.data`. */
  privateKey: base64Of(28, 28).describe('The private key: base64 of 28 bytes.'),
  /** The plist's `sharedSecret.key.data`. */
  sharedSecret: base64Of(16, 64).describe('The primary shared secret, base64.'),
  /** The plist's `secondarySharedSecret.key.data` (or `secureLocationsSharedSecret`). */
  secondarySharedSecret: base64Of(16, 64).describe('The secondary shared secret, base64.'),
  /** The plist's `pairingDate`. */
  pairedAt: z.iso.datetime().describe('When the item was paired.'),
  /** The plist's `identifier`: the beacon's own id, which tells a second import it is the same. */
  identifier: z
    .string()
    .regex(/^[A-Za-z0-9-]{1,64}$/)
    .nullable()
    .describe("The beacon's own id from the export, or null."),
  /** The plist's `model`, as text the helper passes on; never shown or followed. */
  model: z
    .string()
    .regex(/^[A-Za-z0-9 ,._-]{0,40}$/)
    .nullable()
    .describe("The export's model text, or null."),
  /** The key alignment record, when the export has one: where the item's key index stood. */
  alignedAt: z.iso.datetime().nullable().describe('When its key index was last seen, or null.'),
  alignedIndex: z.int().min(0).max(10_000_000).nullable().describe('Its key index then, or null.'),
})
export type ItemKey = z.output<typeof ItemKey>

export const importItems = defineAction({
  name: 'presence.importItems',
  label: 'Add items from an export',
  description:
    "Adds Find My items from the keys the body read out of the owner's export file: the keys go into the portal's encrypted secret and each name becomes an item. An item already held is updated, by its identifier. Answers counts only. The owner's only.",
  input: z.object({
    items: z
      .array(
        z.object({
          name: z
            .string()
            .max(200)
            .describe("The item's name from the export: outside text, cut to a label."),
          key: ItemKey.describe("The item's key material."),
        }),
      )
      .min(1)
      .max(MAX_ITEMS)
      .describe('The ticked items, at most 32.'),
  }),
  output: z.object({
    /** Items that are new. */
    added: z.int().min(0),
    /** Items already held, whose key was replaced. */
    updated: z.int().min(0),
    /** Items with a key held after this import. */
    held: z.int().min(0),
  }),
  mutates: true,
  tool: false,
  automatable: false,
})

/** A named event (ADR-0026): an item's report entered a named place. Ids and a time only. */
export const itemAtPlace = defineEvent({
  topic: 'presence.itemAtPlace',
  description:
    "Sent when one of the owner's Find My items is reported inside a named place: the item's id, the place's id and when.",
  payload: z.object({ itemId: EventId, placeId: EventId, at: z.iso.datetime() }),
  retain: false,
})

/** A named event (ADR-0026): an item's report left a named place. */
export const itemLeftPlace = defineEvent({
  topic: 'presence.itemLeftPlace',
  description:
    "Sent when one of the owner's Find My items is reported outside the named place it was in: the item's id, that place's id and when.",
  payload: z.object({ itemId: EventId, placeId: EventId, at: z.iso.datetime() }),
  retain: false,
})
