// Hue's public contract: what its widget, the assistant and HTTP callers see. No server code
// here, so the widget imports it too. hue.status, hue.set and hue.mood keep v0.1's action names
// and result shapes, with fields only added. Silas's tools return data and never call AI (#138),
// so hue.mood is no longer a tool: it stays for the widget's mood box, and Silas uses hue.paint.
import { defineAction, defineEvent, EventId } from '@silas/sdk'
import { z } from 'zod'

/** "#rrggbb". */
const Hex = z.string().regex(/^#[0-9a-f]{6}$/)

/** What a light can show: colours and whites, whites only, or brightness only. */
export const LightKind = z.enum(['color', 'ambiance', 'dimmable'])

export const status = defineAction({
  name: 'hue.status',
  label: 'Show the lights',
  description:
    'Smart lights: which rooms and lights are on, brightness, reachability, what each light can show (kind: color, ambiance for whites only, dimmable for brightness only), and scene names. Use it for questions about the lights.',
  input: z.object({}),
  output: z.object({
    ok: z.boolean(),
    rooms: z.array(
      z.object({
        name: z.string(),
        type: z.enum(['Room', 'Zone']),
        on: z.enum(['all', 'some', 'off']),
        bri_pct: z.number().optional(),
      }),
    ),
    lights: z.array(
      z.object({
        name: z.string(),
        room: z.string().optional(),
        on: z.boolean(),
        bri_pct: z.number().optional(),
        reachable: z.boolean(),
        kind: LightKind,
      }),
    ),
    scenes: z.array(z.string()),
  }),
})

export const set = defineAction({
  name: 'hue.set',
  label: 'Turn lights on or off',
  description:
    'Smart lights: turn a room, zone or single light on/off, set brightness in percent, or apply a named scene. Use for "turn off the lights", "bedroom to 30%", "kitchen on". Use target "all" when no room is named. For colours, white warmth or a mood ("cozy", "make it blue"), use hue_paint instead. Returns the state re-read from the bridge.',
  input: z.object({
    target: z
      .string()
      .min(1)
      .max(100)
      .describe('Room, zone or light name (e.g. "Living room", "Office"), or "all"'),
    power: z.enum(['on', 'off']).optional().describe('Turn it on or off'),
    brightness: z.number().min(1).max(100).optional().describe('Brightness 1-100 percent'),
    scene: z.string().min(1).max(100).optional().describe('Scene name'),
  }),
  output: z.object({
    ok: z.boolean(),
    target: z.string(),
    type: z.enum(['group', 'light']),
    requested: z.object({
      on: z.boolean().optional(),
      bri: z.number().optional(),
      scene: z.string().optional(),
    }),
    verified_state: z.object({
      any_on: z.boolean().optional(),
      all_on: z.boolean().optional(),
      on: z.boolean().optional(),
      bri: z.number().optional(),
    }),
    error: z.string().optional(),
  }),
  mutates: true,
})

export const paint = defineAction({
  name: 'hue.paint',
  label: 'Set colours',
  description:
    'Smart lights: set single lights to a colour, a white warmth and a brightness, for colours and moods ("cozy movie night", "make the den blue", "warm and dim"). Pick the lights from hue_status: its kind says what each can show (color: colours and whites; ambiance: whites only; dimmable: brightness only). Give a colour as #rrggbb or a white as kelvin (2200 warm, 2700 soft, 4000 neutral, 6500 daylight), not both. Unreachable lights are skipped. Returns each light re-read from the bridge.',
  input: z.object({
    lights: z
      .array(
        z.object({
          light: z.string().min(1).max(100).describe('Light name, as hue_status shows it'),
          on: z
            .boolean()
            .optional()
            .describe('Turn it on or off; a colour or brightness turns it on'),
          brightness: z.number().min(1).max(100).optional().describe('Brightness 1-100 percent'),
          color: z
            .string()
            .regex(/^#[0-9a-fA-F]{6}$/)
            .optional()
            .describe('A colour as #rrggbb, for color lights'),
          kelvin: z
            .int()
            .min(1000)
            .max(10000)
            .optional()
            .describe('A white temperature in kelvin, for color or ambiance lights'),
        }),
      )
      .min(1)
      .max(50)
      .describe('The lights to set, one entry each'),
  }),
  output: z.object({
    ok: z.boolean(),
    /** Each light changed, as the bridge reports it afterwards. */
    painted: z.array(
      z.object({
        light: z.string(),
        on: z.boolean(),
        bri_pct: z.number().optional(),
        color: Hex.optional(),
        kelvin: z.number().optional(),
        /** Whether the bridge shows it on or off as asked. */
        verified: z.boolean(),
        error: z.string().optional(),
      }),
    ),
    skipped_unreachable: z.array(z.string()),
    error: z.string().optional(),
  }),
  mutates: true,
})

export const mood = defineAction({
  name: 'hue.mood',
  label: 'Set a mood',
  description:
    "Smart lights: Claude picks colours from a free description, for the widget's mood box. Silas uses hue_paint.",
  input: z.object({
    description: z
      .string()
      .min(1)
      .max(500)
      .describe('What the lights should look like, including the room if one was named'),
  }),
  output: z.object({
    ok: z.boolean(),
    result: z.string(),
    lights_changed: z.number(),
    skipped_unreachable: z.number(),
    error: z.string().optional(),
  }),
  mutates: true,
  tool: false,
  timeoutMs: 90_000,
})

export const Light = z.object({
  id: z.string(),
  name: z.string(),
  on: z.boolean(),
  reachable: z.boolean(),
  /** 1–254, as the bridge counts. */
  bri: z.number().nullable(),
  /** Its colour as shown, while it's on and reachable. */
  color: Hex.nullable(),
  kind: LightKind,
  /** Its white range in mireds, for the picker. */
  ct: z.object({ min: z.number(), max: z.number() }),
  /** Its picker's starting point. */
  hue: z.number().nullable(),
  sat: z.number().nullable(),
  ctNow: z.number().nullable(),
  /**
   * What holds it now (ADR-0068): `game` while an active Red Light lock holds it, `signal` while
   * a signal shows on it (#1259), null when nothing does. The game comes first. A rule's change
   * to a held light waits for the hold to end (#1257).
   */
  heldBy: z.enum(['game', 'signal']).nullable().default(null),
})
export type Light = z.output<typeof Light>

export const Scene = z.object({
  id: z.string(),
  name: z.string(),
  /** Up to four colours of the lights it turns on. */
  swatches: z.array(Hex),
})

export const Room = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(['Room', 'Zone']),
  anyOn: z.boolean(),
  allOn: z.boolean(),
  /** The average of its lights that are on, else the room's last setting; 1–254. */
  bri: z.number().nullable(),
  lightsOn: z.number(),
  lightsTotal: z.number(),
  /** When it was last seen turning on, while it's on. */
  onSince: z.iso.datetime().nullable(),
  /** The colours of its lights that are on, for the card. */
  colors: z.array(Hex),
  lights: z.array(Light),
  scenes: z.array(Scene),
  /** Its own timer (#1240), on a Room the owner set one for; null otherwise. */
  timer: z
    .object({
      offAfterMinutes: z.int(),
      warnMinutes: z.int(),
      /** When it turns off, while it's on and not kept; null otherwise. */
      offAt: z.iso.datetime().nullable(),
      /** The owner pressed Keep: on until turned off. */
      kept: z.boolean(),
    })
    .nullable()
    .default(null),
})
export type Room = z.output<typeof Room>

/** A built-in theme's id (presets.ts) or one of the owner's (`own-<n>`). */
export const ThemeId = z.string().regex(/^[a-z0-9-]{1,40}$/)

/**
 * A light theme (#938): colours given to a room's colour lights in turn, a white for the lights
 * that show only whites, and one brightness. With no colours, every light takes the white.
 */
export const Theme = z.object({
  id: ThemeId,
  name: z.string().trim().min(1).max(40),
  /** Shipped in presets.ts: it can't be changed or deleted. */
  builtIn: z.boolean(),
  colors: z.array(Hex).max(6),
  /** In kelvin, 2000 (warm) to 6500 (daylight). */
  kelvin: z.int().min(2000).max(6500),
  /** 1–100 %. */
  brightness: z.int().min(1).max(100),
})
export type Theme = z.output<typeof Theme>

/** The animations a room can run (#938); presets.ts names and describes each. */
export const EFFECT_IDS = [
  'drift',
  'aurora',
  'breathe',
  'candle',
  'party',
  'colorloop',
  'sunrise',
] as const
export const EffectId = z.enum(EFFECT_IDS)
export type EffectId = z.output<typeof EffectId>
export const EFFECT_SPEEDS = ['slow', 'medium', 'fast'] as const
export const EffectSpeed = z.enum(EFFECT_SPEEDS)

/** An animation running in a room (room "0" is every light). */
export const RunningEffect = z.object({
  room: z.string(),
  effect: EffectId,
  /** The theme it animates (drift), or null. */
  theme: ThemeId.nullable(),
  speed: EffectSpeed,
  startedAt: z.iso.datetime(),
  /** When it stops by itself, or null while it runs until stopped. */
  endsAt: z.iso.datetime().nullable(),
})
export type RunningEffect = z.output<typeof RunningEffect>

/** What a signal targets (#1259): one light, or a room's or zone's lights, by bridge id. */
export const SignalTarget = z.object({
  kind: z.enum(['light', 'room']),
  id: z.string().regex(/^\d{1,4}$/),
})
export type SignalTarget = z.output<typeof SignalTarget>

/**
 * A signal's colour (#1259), as the bridge counts: a hue (0 to 65535: 0 red, 10923 yellow, 21845
 * green, 43690 blue, 54613 pink) with a saturation (0 to 254), or a white in mireds (153 cool
 * daylight to 500 warm).
 */
export const SignalColour = z.union([
  z.object({ hue: z.int().min(0).max(65535), sat: z.int().min(0).max(254) }).strict(),
  z.object({ ct: z.int().min(153).max(500) }).strict(),
])
export type SignalColour = z.output<typeof SignalColour>

export const SIGNAL_SHOWS = ['steady', 'pulse', 'flash'] as const

/** An active signal (#1259), as the dashboard lists it. */
export const ActiveSignal = z.object({
  key: z.string(),
  target: SignalTarget,
  colour: SignalColour,
  show: z.enum(SIGNAL_SHOWS),
  /** When it clears by itself, or null while it holds until cleared. */
  until: z.iso.datetime().nullable(),
  /** Its lights showing it now, and those waiting for the game's lock to end. */
  showing: z.array(z.string()),
  waiting: z.array(z.string()),
})
export type ActiveSignal = z.output<typeof ActiveSignal>

export const Dashboard = z.object({
  rooms: z.array(Room),
  /** Over rooms only, as v0.1 counts. */
  lightsOn: z.number(),
  lightsTotal: z.number(),
  /** Why the bridge couldn't be read, when it couldn't. */
  error: z.string().nullable(),
  /** When the bridge was last read. */
  updatedAt: z.iso.datetime().nullable(),
  /** The animations running now (#938). */
  effects: z.array(RunningEffect).default([]),
  /** The lights hue.switchAll turned off and puts back as they were when switched on again. */
  restorable: z.number().default(0),
  /** The signals holding a light now (#1259), oldest first. */
  signals: z.array(ActiveSignal).default([]),
})
export type Dashboard = z.output<typeof Dashboard>

export const dashboard = defineAction({
  name: 'hue.dashboard',
  label: 'Show the rooms',
  description:
    'Everything the Hue widget shows: rooms, their lights and scenes, colours and on-for times.',
  input: z.object({}),
  output: Dashboard,
  tool: false,
})

export const apply = defineAction({
  name: 'hue.apply',
  label: 'Change a room or light',
  description:
    'Changes one room or light from the widget: on/off, brightness, colour, white or a scene.',
  input: z.object({
    kind: z.enum(['room', 'light']),
    /** A room's or light's bridge id; room "0" is every light. */
    id: z.string().regex(/^\d{1,4}$/),
    on: z.boolean().optional(),
    bri: z.int().min(1).max(254).optional(),
    hue: z.int().min(0).max(65535).optional(),
    sat: z.int().min(0).max(254).optional(),
    ct: z.int().min(153).max(500).optional(),
    scene: z.string().min(1).max(64).optional(),
  }),
  output: Dashboard,
  mutates: true,
  tool: false,
})

export const switchAll = defineAction({
  name: 'hue.switchAll',
  label: 'Turn every light off or back on',
  description:
    "The Lights card's all-lights switch: off saves each light that is on as it is, then turns every light off; on puts those lights back as they were (with none saved, every light comes on).",
  input: z.object({ on: z.boolean() }),
  output: Dashboard,
  mutates: true,
  tool: false,
})

/** A room's or zone's bridge id, as hue.rooms and hue.dashboard give it. */
const RoomId = z.string().regex(/^\d{1,4}$/)

export const lightFor = defineAction({
  name: 'hue.lightFor',
  label: 'Light a room for a while',
  description:
    'Turns a room or zone on for some minutes, then off, for automations. A room with any light already on is left alone, so a light someone turned on is never turned off by it.',
  input: z.object({
    roomId: RoomId.describe("The room's or zone's bridge id, as hue.rooms gives it"),
    minutes: z.int().min(1).max(120).describe('How long it stays on, 1-120 minutes'),
    brightness: z
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe("Brightness 1-100 percent; the room's last brightness when left out"),
  }),
  output: z.object({
    /** True when it turned the room on now. */
    changed: z.boolean(),
    /** True when the room was already held on by an earlier call: its time was extended. */
    extended: z.boolean(),
    /** When the poll turns it off; null when nothing is held. */
    until: z.iso.datetime().nullable(),
  }),
  mutates: true,
  tool: false,
})

export const rooms = defineAction({
  name: 'hue.rooms',
  label: 'List the rooms',
  description: "The bridge's rooms and zones, as choices for an automation's room setting.",
  input: z.object({}),
  output: z.object({
    choices: z.array(z.object({ id: RoomId, label: z.string() })).max(200),
  }),
  tool: false,
})

/** A room's own timer (#1240), as hue.roomTimers lists it. */
export const RoomTimer = z.object({
  room: RoomId,
  offAfterMinutes: z.int().min(5).max(720),
  warnMinutes: z.int().min(0).max(60),
})
export type RoomTimer = z.output<typeof RoomTimer>

export const roomTimers = defineAction({
  name: 'hue.roomTimers',
  label: "List the rooms' timers",
  description:
    'The rooms with their own timer: off after so many minutes, with a warning so many minutes before.',
  input: z.object({}),
  output: z.object({ timers: z.array(RoomTimer).max(200) }),
  tool: false,
})

export const setRoomTimer = defineAction({
  name: 'hue.setRoomTimer',
  label: "Set a room's timer",
  description:
    'Gives a room its own timer: turned on for any reason, its lights go off by themselves after offAfterMinutes, with a Telegram warning warnMinutes before that offers "Keep on until I turn it off". offAfterMinutes null clears the timer. Rooms only (not zones), by bridge id from hue.rooms. Use for "turn the utility room off after an hour".',
  input: z.object({
    room: RoomId.describe("The room's bridge id, as hue.rooms gives it"),
    offAfterMinutes: z
      .int()
      .min(5)
      .max(720)
      .nullable()
      .describe('Minutes on before it turns off, 5-720; null clears the timer'),
    warnMinutes: z
      .int()
      .min(0)
      .max(60)
      .optional()
      .describe('Minutes before the off to warn, 0-60 (0: no warning); 10 when left out'),
  }),
  output: z.object({ timer: RoomTimer.nullable() }),
  mutates: true,
})

/** A sensor's bridge id (#511). */
const SensorId = z.string().regex(/^\d{1,4}$/)

export const sensors = defineAction({
  name: 'hue.sensors',
  label: 'List the sensors',
  description:
    "The bridge's motion sensors and buttons, as choices for an automation's sensor setting; `kind` keeps one of the two.",
  input: z.object({
    kind: z.enum(['motion', 'button']).optional().describe('Only motion sensors, or only buttons'),
  }),
  output: z.object({
    choices: z.array(z.object({ id: SensorId, label: z.string() })).max(200),
  }),
  tool: false,
})

/** The caller's id for a lock: the nudge engine passes "<nudge name>:<day>". */
const LockKey = z.string().regex(/^[A-Za-z0-9._:-]{1,120}$/)

/** A light's bridge id, as hue.lights gives it. */
const LightId = z.string().regex(/^\d{1,4}$/)

/**
 * A check (ADR-0088, #1262): whether a room, zone or light is on now, for a light rule's "Only
 * if". From the poll's last read, no bridge call while it is fresh; a light the bridge can't
 * reach is off.
 */
export const isOn = defineAction({
  name: 'hue.isOn',
  label: 'A room or light is on',
  description:
    'Whether a room, zone or light is on now, from the latest read of the bridge: a room while any of its lights is on, a light while it is on and answering. A check a light rule asks about now.',
  input: z.object({
    kind: z.enum(['room', 'light']),
    id: z.string().regex(/^\d{1,4}$/),
  }),
  output: z.object({ on: z.boolean() }),
  tool: false,
  check: true,
})

export const lights = defineAction({
  name: 'hue.lights',
  label: 'List the lights',
  description:
    "Every light the bridge knows, as choices: its id, name, its room's name, what it can show (kind), whether it is reachable, and whether an active lock holds it now.",
  input: z.object({}),
  output: z.object({
    choices: z
      .array(
        z.object({
          id: LightId,
          label: z.string(),
          /** The name of the Room that lists it; null when none does. */
          room: z.string().nullable(),
          kind: LightKind,
          /** As the bridge says; true when it doesn't say. */
          reachable: z.boolean(),
          /** True while an active (not ending) lock holds it. */
          locked: z.boolean(),
        }),
      )
      .max(200),
  }),
  tool: false,
})

export const lock = defineAction({
  name: 'hue.lock',
  label: 'Lock lights in a colour',
  description:
    "Locks a room or zone, or single lights, in a colour, for the nudge engine: the lights turn to the colour one by one over fadeMinutes, and each poll sets back any that are changed or switched off (after backAfter's minutes for a light it names), until hue.unlock puts every light back as it was. A light that shows only whites is dimmed instead. A lock given lights is a set of its own (with the room's lights when a room is given too) and puts back only its own lights; where another lock holds one of them, the older lock keeps it and it goes back when both have ended. Locking again with the same key changes nothing; a room sharing a light with another locked room or zone is refused. An automation holds lights until something is done in three actions: this with a key of its own, a wait until the event that ends it (with the longest time to hold), then hue.unlock with the same key.",
  input: z
    .object({
      room: RoomId.optional().describe(
        "The room's or zone's bridge id, as hue.rooms gives it; with lights, its lights join them",
      ),
      lights: z
        .array(LightId)
        .min(1)
        .max(50)
        .refine((ids) => new Set(ids).size === ids.length, 'Each light once.')
        .optional()
        .describe(
          "Bridge light ids, as hue.lights gives them: the lock holds only these (and the room's)",
        ),
      key: LockKey.describe("The caller's id for this lock; hue.unlock ends it"),
      fadeMinutes: z
        .int()
        .min(0)
        .max(60)
        .default(10)
        .describe('Minutes over which the lights turn, one by one (0: all at once)'),
      colour: z
        .string()
        .regex(/^#(?!000000$)[0-9a-fA-F]{6}$/)
        .default('#ff0000')
        .describe('The colour, as #rrggbb (not black, which a light shows as white)'),
      backAfter: z
        .record(LightId, z.int().min(0).max(120).nullable())
        .refine((r) => Object.keys(r).length <= 50, 'At most 50 lights.')
        .optional()
        .describe(
          'Per light id: once it has shown the colour and is changed, the minutes before it is set back (0: at once; null: not while the lock holds). A light not named is set back at once.',
        ),
    })
    .refine((i) => i.room !== undefined || i.lights !== undefined, 'Name a room or some lights.'),
  output: z.object({
    /**
     * False when a room shares a light with another locked room or zone, or when none of the
     * lock's lights is on the bridge.
     */
    locked: z.boolean(),
    /** How many lights the lock holds. */
    lights: z.int().min(0),
  }),
  mutates: true,
  tool: false,
})

export const unlock = defineAction({
  name: 'hue.unlock',
  label: 'End a lock',
  description:
    "Ends one lock by its key. When it was the room's last lock, every light is put back as it was before the lock; the poll retries any that didn't take. An unknown key changes nothing. An automation that locked with a key of its own ends its hold with that key.",
  input: z.object({ key: LockKey.describe('The key hue.lock was given') }),
  output: z.object({
    /** False when no lock had that key (or it had ended already). */
    released: z.boolean(),
    /** How many lights were sent back to their state from before the lock. */
    restored: z.int().min(0),
  }),
  mutates: true,
  tool: false,
})

export const unlockAll = defineAction({
  name: 'hue.unlockAll',
  label: 'End every lock',
  description:
    'Ends every lock and puts every locked room back as it was: the kill switch for the hub and cli.',
  input: z.object({}),
  output: z.object({ released: z.int().min(0) }),
  mutates: true,
  tool: false,
})

export const cue = defineAction({
  name: 'hue.cue',
  label: 'Make a room breathe',
  description:
    "Makes a room's lights breathe, without changing them: once (short) or for 15 seconds (long). A room under a lock isn't cued.",
  input: z.object({
    room: RoomId.describe("The room's or zone's bridge id, as hue.rooms gives it"),
    strength: z.enum(['short', 'long']).describe('short: one breath; long: 15 seconds'),
  }),
  output: z.object({ cued: z.boolean() }),
  mutates: true,
  tool: false,
})

/**
 * The caller's id for a signal: an automation passes one of its own, such as "laundry". It goes
 * out on hue.signalCleared, so it is an event id.
 */
const SignalKey = EventId

export const signal = defineAction({
  name: 'hue.signal',
  label: 'Show a signal on a light',
  description:
    'Shows that something happened on a light or a room until it is cleared: "turn the office light blue when the laundry timer is done, until I clear it". The lights take the colour (steady, or pulse or flash now and then), hold it, and go back to what they were doing when it clears: on hue.clearSignal, after `minutes`, when the light is switched off, or on a dimmer press in that room. For a rule, give bridge ids from hue.lights (a light) or hue.rooms (a room), never names, and a key of its own. A Red Light lock comes first: on a locked light the signal waits and shows once the lock ends. The same key again changes that signal. Not for a plain colour change (hue_paint) or a breath (hue.cue).',
  input: z.object({
    target: SignalTarget.describe(
      'kind light with a bridge light id from hue.lights, or kind room with a room or zone id from hue.rooms',
    ),
    colour: SignalColour.describe(
      'A hue 0-65535 (0 red, 10923 yellow, 21845 green, 43690 blue, 54613 pink) with sat 0-254 (254 strongest), or a white as ct in mireds (153 cool to 500 warm)',
    ),
    show: z
      .enum(SIGNAL_SHOWS)
      .default('steady')
      .describe(
        'steady: the colour; pulse: it breathes for 15 seconds each minute; flash: it blinks every 10 seconds',
      ),
    minutes: z
      .int()
      .min(1)
      .max(720)
      .optional()
      .describe('Clears by itself after this many minutes; left out, it holds until cleared'),
    key: SignalKey.describe("The caller's id for this signal; hue.clearSignal ends it"),
  }),
  output: z.object({
    /** How many of its lights show it now. */
    shown: z.int().min(0),
    /** How many wait for a lock on them to end. */
    waiting: z.int().min(0),
  }),
  mutates: true,
})

export const clearSignal = defineAction({
  name: 'hue.clearSignal',
  label: 'Clear a signal',
  description:
    'Clears a signal by its key, or every signal on a light or a room: its lights go back to what they were doing before it (or to what a rule set for them meanwhile). Clearing one that has already cleared changes nothing. In a rule it is the last action after a wait until an event ("blue until the dryer is done"), with the key its hue.signal was given.',
  input: z
    .object({
      key: SignalKey.optional().describe('The key hue.signal was given'),
      target: SignalTarget.optional().describe(
        'Every signal on this light, or on any light of this room or zone',
      ),
    })
    .refine((i) => (i.key === undefined) !== (i.target === undefined), 'Give a key or a target.'),
  output: z.object({ cleared: z.int().min(0) }),
  mutates: true,
  // Its name says it clears (#515): Silas never offers to let it run without asking. It deletes
  // no data: the lights go back.
  risk: 'delete',
})

export const themes = defineAction({
  name: 'hue.themes',
  label: 'List the light themes',
  description: "Every light theme: the built-in ones (presets.ts), then the owner's own.",
  input: z.object({}),
  output: z.object({ themes: z.array(Theme) }),
  tool: false,
})

export const applyTheme = defineAction({
  name: 'hue.applyTheme',
  label: 'Apply a light theme',
  description:
    'Paints a room (or room "0", every light) in a theme: its colours go to the colour lights in turn, its white to the lights that show only whites, at its brightness. Stops the room\'s animation first. A room under a lock isn\'t changed.',
  input: z.object({
    room: RoomId.describe('The room\'s or zone\'s bridge id, or "0" for every light'),
    theme: ThemeId,
  }),
  output: Dashboard,
  mutates: true,
  tool: false,
})

export const saveTheme = defineAction({
  name: 'hue.saveTheme',
  label: 'Save a light theme',
  description:
    "Saves one of the owner's themes, or changes one with its id. A built-in theme can't be changed.",
  input: z.object({
    /** One of the owner's own themes to change; none makes a new one. */
    id: ThemeId.optional(),
    name: Theme.shape.name,
    colors: Theme.shape.colors,
    kelvin: Theme.shape.kelvin,
    brightness: Theme.shape.brightness,
  }),
  output: z.object({ theme: Theme }),
  mutates: true,
  tool: false,
})

export const deleteTheme = defineAction({
  name: 'hue.deleteTheme',
  label: 'Delete a light theme',
  description: "Deletes one of the owner's themes. A built-in theme can't be deleted.",
  input: z.object({ id: ThemeId }),
  output: z.object({ deleted: z.boolean() }),
  mutates: true,
  risk: 'delete',
  tool: false,
})

export const startEffect = defineAction({
  name: 'hue.startEffect',
  label: 'Start a light animation',
  description:
    'Starts an animation in a room (or room "0", every light), in place of any running there: its lights\' states are kept first, so stopping puts them back. drift needs a theme. A room under a lock isn\'t animated.',
  input: z.object({
    room: RoomId.describe('The room\'s or zone\'s bridge id, or "0" for every light'),
    effect: EffectId,
    /** The theme drift animates. */
    theme: ThemeId.optional(),
    speed: EffectSpeed.default('medium'),
    /** sunrise: how long it takes (20 by default). Any other: stop after this long. */
    minutes: z.int().min(1).max(480).optional(),
  }),
  output: z.object({
    started: z.boolean(),
    /** Why not, when it didn't start. */
    reason: z.enum(['locked', 'no-lights', 'unknown-theme', 'needs-theme']).optional(),
  }),
  mutates: true,
  tool: false,
})

export const stopEffect = defineAction({
  name: 'hue.stopEffect',
  label: 'Stop a light animation',
  description:
    "Stops a room's animation and, unless told not to, puts its lights back as they were before it started.",
  input: z.object({ room: RoomId, restore: z.boolean().default(true) }),
  output: z.object({ stopped: z.boolean() }),
  mutates: true,
  tool: false,
})

export const updated = defineEvent({
  topic: 'hue.updated',
  label: 'the lights change',
  description:
    'Sent when the lights change, with what the widget shows, and at least once a minute while the bridge answers, so its age says how fresh it is.',
  payload: Dashboard,
})

export const roomSwitched = defineEvent({
  topic: 'hue.roomSwitched',
  label: "a room's or zone's lights go on or off",
  description:
    'Sent when the poll sees a room or zone go from all off to on, or back to all off. Carries its bridge id, never its name.',
  payload: z.object({
    /** The bridge's group id: hue.dashboard's room id. */
    roomId: EventId,
    type: z.enum(['Room', 'Zone']),
    /** True: some of its lights came on. False: all of them are off now. */
    on: z.boolean(),
    at: z.iso.datetime(),
  }),
  retain: false,
})

export const motion = defineEvent({
  topic: 'hue.motion',
  label: 'a motion sensor sees motion',
  description:
    'Sent when the poll sees a motion sensor report motion since the last poll. Carries its bridge id, never its name.',
  payload: z.object({
    /** The sensor's bridge id: hue.sensors' choice id. */
    sensorId: EventId,
    /** When the bridge saw it (its `lastupdated`, UTC). */
    at: z.iso.datetime(),
  }),
  retain: false,
})

export const buttonPressed = defineEvent({
  topic: 'hue.buttonPressed',
  label: "a button or dimmer switch's button is pressed",
  description:
    "Sent once per press of a button or dimmer switch's button, seen by the poll within about 10 seconds. Carries its bridge id and the button's number, never its name.",
  payload: z.object({
    /** The sensor's bridge id: hue.sensors' choice id. */
    sensorId: EventId,
    /** Which of its buttons, 1 to 4. */
    button: z.int().min(1).max(4),
    /** When the bridge saw it (its `lastupdated`, UTC). */
    at: z.iso.datetime(),
  }),
  retain: false,
})

export const signalCleared = defineEvent({
  topic: 'hue.signalCleared',
  label: 'a signal on a light clears',
  description:
    "Sent when a signal ends and its lights go back: by the owner (hue.clearSignal from the body, Silas or a door), a rule's hue.clearSignal, its minutes running out, its light switched off, or a dimmer press. Carries the signal's key, never a light's name.",
  payload: z.object({
    /** The key hue.signal was given. */
    key: EventId,
    by: z.enum(['owner', 'time', 'off', 'button', 'rule']),
    at: z.iso.datetime(),
  }),
  retain: false,
})

export const lockChanged = defineEvent({
  topic: 'hue.lockChanged',
  label: "a room's or a light set's lock starts or ends",
  description:
    "Sent when a room's, a zone's or a lock's own set of lights' first lock starts, and when its last lock has ended and its lights are put back. Carries the room's bridge id, or the set's own id (set- and a hash, never the key), never a name or a lock's key.",
  payload: z.object({
    /** The bridge's group id (hue.dashboard's room id), or a lock set's own `set-…` id. */
    roomId: EventId,
    /** True: the first lock started. False: the last lock ended and its lights are back. */
    locked: z.boolean(),
    at: z.iso.datetime(),
  }),
  retain: false,
})
