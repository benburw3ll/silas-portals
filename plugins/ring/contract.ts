// Ring's public contract: what its widget, the assistant and HTTP callers see. No server code
// here, so the widget imports it too. Names are public: once released, renaming an action or
// event needs an alias.
//
// Ring ids (cameras, events) are kept as strings: Ring's event ids are 64-bit numbers, which a
// JavaScript number can't hold exactly.
import { ChatPhoto, defineAction, defineEvent, EventId } from '@silas/sdk'
import { z } from 'zod'

const RingId = z.string().regex(/^[0-9]{1,24}$/)
const BlobId = z.string().regex(/^[0-9a-f]{64}$/)

export const Camera = z.object({
  id: RingId,
  name: z.string(),
  /** Ring's model name, like "Doorbell 2". */
  model: z.string().nullable(),
  /** Battery %, or null for a wired camera or when Ring doesn't say. */
  battery: z.number().nullable(),
  /** A battery camera wakes up for every fresh snapshot, so it gets one at most hourly. */
  onBattery: z.boolean(),
})
export type Camera = z.infer<typeof Camera>

export const RingEvent = z.object({
  /** Ring's event ("ding") id. */
  id: RingId,
  cameraId: RingId,
  /** Ring's kind: "ding" (the button), "motion", "on_demand" (someone opened live view), or another. */
  kind: z.string(),
  /** What Ring's computer vision saw for motion: "human", "vehicle", "package"..., or null. */
  detection: z.string().nullable(),
  at: z.iso.datetime(),
  /** Ring's recording status ("ready" when a clip can be fetched), or null. */
  recording: z.string().nullable(),
})
export type RingEvent = z.infer<typeof RingEvent>

export const Snapshot = z.object({
  cameraId: RingId,
  /** The blob to fetch with ring.image. */
  id: BlobId,
  /** When the camera took it. */
  takenAt: z.iso.datetime(),
})
export type Snapshot = z.infer<typeof Snapshot>

/**
 * How the plugin reaches Ring, through core's own Ring client.
 * - "ok": working.
 * - "down": can't reach Ring; `message` says why.
 * - "signed_out": no Ring token is stored yet.
 * - "reauth_needed": Ring refused the token. Someone has to sign in again, with 2FA (ring.signIn).
 */
export const Connection = z.object({
  status: z.enum(['ok', 'down', 'signed_out', 'reauth_needed']),
  /** When it last changed to this status; null before the first check. */
  since: z.iso.datetime().nullable(),
  message: z.string().nullable(),
})
export type Connection = z.infer<typeof Connection>

export const Dashboard = z.object({
  connection: Connection,
  /** Each camera with its latest snapshot (null until one is fetched). */
  cameras: z.array(Camera.extend({ snapshot: Snapshot.nullable() })),
  /** The latest events of every camera, newest first (at most 15). */
  events: z.array(RingEvent),
  /** When the cameras and events were last read from Ring; null before the first. */
  updatedAt: z.iso.datetime().nullable(),
})
export type Dashboard = z.infer<typeof Dashboard>

export const events = defineAction({
  name: 'ring.events',
  label: 'List recent events',
  description:
    'Ring doorbell camera: recent doorbell rings and motion events with times. Use for "did anyone come by", "any motion at the door".',
  input: z.object({
    limit: z
      .number()
      .int()
      .min(1)
      .max(30)
      .default(8)
      .describe('How many recent events to list for each camera.'),
  }),
  output: z.object({
    ok: z.literal(true),
    cameras: z.array(
      z.object({
        name: z.string(),
        battery: z.number().nullable(),
        events: z.array(
          z.object({
            /** "Doorbell ring", "Person detected", "Motion", "Motion (vehicle)", "Live view"... */
            what: z.string(),
            at: z.iso.datetime(),
            /** The time in the owner's time zone, like "Nov 4, 3:05 PM". */
            local: z.string(),
          }),
        ),
      }),
    ),
  }),
})

export const snapshot = defineAction({
  name: 'ring.snapshot',
  label: 'Send a snapshot',
  description:
    'Ring doorbell camera: take a snapshot and send the photo to this chat ("show me the front door").',
  input: z.object({
    fresh: z
      .boolean()
      .default(true)
      .describe(
        'True wakes the camera for a new photo; false sends the latest one it has, which saves its battery.',
      ),
  }),
  output: z.object({
    ok: z.literal(true),
    camera: z.string(),
    takenAt: z.iso.datetime(),
    battery: z.number().nullable(),
    /** The photo: the assistant sends it to the chat, and Claude sees only that it was sent. */
    chatPhoto: ChatPhoto,
  }),
})

export const dashboard = defineAction({
  name: 'ring.dashboard',
  label: 'Show the cameras',
  description:
    "The Ring widget's data: cameras, their latest snapshots, recent events and the connection.",
  input: z.object({
    stored: z
      .boolean()
      .optional()
      .describe(
        'True answers at once with what is stored: no read of Ring and no wait for a due snapshot.',
      ),
  }),
  output: Dashboard,
  tool: false,
})

export const image = defineAction({
  name: 'ring.image',
  label: 'Show a snapshot',
  description: 'One of the plugin’s snapshots, as base64, for the widget to show.',
  input: z.object({ id: BlobId }),
  output: z.object({ type: z.string(), data: z.base64() }),
  tool: false,
})

export const takeSnapshot = defineAction({
  name: 'ring.takeSnapshot',
  label: 'Take a snapshot',
  description:
    'Wakes the camera for a new snapshot now (the widget’s Refresh), and answers with it.',
  input: z.object({ cameraId: RingId.optional() }),
  output: Snapshot,
  tool: false,
  timeoutMs: 45_000,
})

export const clip = defineAction({
  name: 'ring.clip',
  label: 'Play a clip',
  description:
    'The recorded clip of one event, as base64 MP4, for the widget to play. Fetched from Ring once, then kept.',
  input: z.object({ eventId: RingId }),
  output: z.object({ type: z.literal('video/mp4'), data: z.base64() }),
  tool: false,
  timeoutMs: 90_000,
})

export const liveStart = defineAction({
  name: 'ring.liveStart',
  label: 'Start live view',
  description:
    'Starts live view: takes the widget’s WebRTC offer (with its ICE candidates, no trickle) and answers with Ring’s.',
  input: z.object({
    cameraId: RingId.optional(),
    offer: z.string().min(10).max(60_000).describe('The SDP offer.'),
  }),
  output: z.object({ session: z.string(), answer: z.string() }),
  mutates: true,
  tool: false,
  automatable: false,
  timeoutMs: 45_000,
})

export const liveEnd = defineAction({
  name: 'ring.liveEnd',
  label: 'End live view',
  description: 'Ends a live view session.',
  input: z.object({ session: z.string().min(1).max(100) }),
  output: z.object({ ok: z.literal(true) }),
  mutates: true,
  tool: false,
  automatable: false,
})

export const signIn = defineAction({
  name: 'ring.signIn',
  // Only the hub's own windows: a paired screen never signs in, connects or unpairs (#75).
  hubOnly: true,
  label: 'Sign in to Ring',
  description:
    'Signs in to Ring when the token was refused: the email and password first, then the 2FA code Ring sends. Nothing but the new token is kept.',
  input: z.object({
    email: z.string().min(3).max(200),
    password: z.string().min(1).max(200),
    /** The 2FA code, on the second step. */
    code: z.string().min(4).max(12).optional(),
    /** The first step's attempt id, on the second step. */
    attempt: z.string().max(100).optional(),
  }),
  output: z.discriminatedUnion('status', [
    z.object({ status: z.literal('signed_in') }),
    z.object({
      status: z.literal('code_needed'),
      attempt: z.string(),
      /** Ring's own words on where it sent the code. */
      prompt: z.string(),
    }),
    z.object({ status: z.literal('failed'), message: z.string() }),
  ]),
  mutates: true,
  tool: false,
  automatable: false,
  timeoutMs: 60_000,
})

export const updated = defineEvent({
  topic: 'ring.updated',
  description: 'Sent when the dashboard changes: new events, a new snapshot or the connection.',
  payload: z.object({
    at: z.iso.datetime(),
    what: z.enum(['events', 'snapshot', 'connection', 'cameras']),
  }),
  retain: false,
})

export const ding = defineEvent({
  topic: 'ring.ding',
  description:
    'Sent once when the poll sees a new doorbell ring at most 2 minutes old. Carries the camera and event ids, never a name or a photo.',
  payload: z.object({
    /** The doorbell's id, as ring.dashboard gives it. */
    cameraId: EventId,
    /** Ring's id for the ring, as ring.events gives it. */
    eventId: EventId,
    /** When it rang. */
    at: z.iso.datetime(),
  }),
  retain: false,
})

export const motion = defineEvent({
  topic: 'ring.motion',
  description:
    'Sent once when the poll sees new motion at most 2 minutes old, with whether Ring saw a person. Carries the camera and event ids, never a name or a photo.',
  payload: z.object({
    cameraId: EventId,
    eventId: EventId,
    /** Ring detected a person, not just motion. */
    person: z.boolean(),
    at: z.iso.datetime(),
  }),
  retain: false,
})
