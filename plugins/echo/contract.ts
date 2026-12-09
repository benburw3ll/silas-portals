// The Echo portal's public contract (ADR-0034): what its widget, the assistant and HTTP callers
// see. No server code here, so the widget imports it too. Names are public: renaming one needs an
// alias. Nothing here carries a pairing code except `echo.status`, which only the widget calls:
// it is no tool, and its `may` is never.
import { defineAction, defineEvent, EventId } from '@silas/sdk'
import { z } from 'zod'

/** The most switches the portal keeps. */
export const MAX_SWITCHES = 20
/** A switch's label, as the controller's app shows it and the owner says it. */
export const Label = z.string().trim().min(1).max(40)
/** A switch's id: the portal makes it, "sw-" and random letters. */
export const SwitchId = z.string().regex(/^sw-[a-z]{8}$/)

/** The most sayings the portal keeps. */
export const MAX_SAYINGS = 20
/** A saying's id: the portal makes it, "sy-" and random letters. */
export const SayingId = z.string().regex(/^sy-[a-z]{8}$/)
/** How long `echo.say` keeps a saying's sensor open before it closes it. */
export const SAY_OPEN_MS = 5_000
/** The least time between two flips of one saying. */
export const SAY_EVERY_MS = 30_000

/** A network adapter's name, as the machine names it ("Example Adapter 1"). */
export const AdapterName = z.string().min(1).max(256)

/** One paired controller, as the hub lists it: its fabric's label and vendor id only. */
export const Controller = z.object({
  label: z.string().max(32),
  vendorId: z.int().min(0).max(0xffff),
})

/** The bridge, as the widget shows it. */
export const Status = z.object({
  /**
   * `stopped` while the bridge doesn't run (the portal is on only by a dev default, or core
   * stops); `needs-setup` until a controller paired; `ready` after; `failing` when it couldn't
   * start.
   */
  state: z.enum(['stopped', 'needs-setup', 'ready', 'failing']),
  /** The codes, only while the owner's pairing window is open and no controller is paired. */
  pairing: z
    .object({
      code: z.string().describe('The manual pairing code.'),
      qr: z.string().startsWith('MT:').describe("The QR code's payload text."),
      closesAt: z.iso.datetime(),
      modules: z
        .array(z.string().regex(/^[01]{21}$/))
        .length(21)
        .describe("The QR code's 21 rows, '1' for a dark module: matter.js's own encoder."),
    })
    .optional(),
  controllers: z.int().min(0),
  paired: z.array(Controller),
  switches: z.int().min(0),
  /** Why the bridge is failing, in one line ("Port 5540 is in use."). */
  cause: z.string().max(140).optional(),
  /** The network adapters the bridge can be pinned to, and the owner's pin (ADR-0034 decision 9). */
  network: z.object({
    /** The adapters with an IPv6 link-local address, by name. */
    adapters: z.array(AdapterName).max(32),
    /** The pinned adapter; null for every adapter. */
    pinned: AdapterName.nullable(),
    /** The pinned adapter isn't there: the bridge stays stopped until it's back or another is picked. */
    missing: z.boolean(),
  }),
})
export type Status = z.output<typeof Status>

export const status = defineAction({
  name: 'echo.status',
  label: 'Show the bridge',
  description:
    "The Echo bridge's state, the paired controllers and, while the owner's pairing window is open, the pairing codes. For the widget only.",
  input: z.object({}),
  output: Status,
  tool: false,
  automatable: false,
})

/** The switches, as an automation's `choice` param lists them (AutomationChoices). */
export const Switches = z.object({
  choices: z.array(z.object({ id: SwitchId, label: Label })),
  on: z.record(z.string(), z.boolean()),
})

export const switches = defineAction({
  name: 'echo.switches',
  label: 'List the switches',
  description:
    "The owner's Echo switches, each with its id and name, and which are on. Call it when the owner asks about a switch the Echo turns on or off.",
  input: z.object({}),
  output: Switches,
})

export const addSwitch = defineAction({
  name: 'echo.addSwitch',
  label: 'Add a switch',
  description:
    'Adds a named switch the Echo can turn on and off by voice, and returns the switches. Call it when the owner asks for a new Echo switch.',
  input: z.object({
    label: Label.describe('The name the owner says to the Echo, 1 to 40 characters.'),
  }),
  output: Switches,
  mutates: true,
})

export const removeSwitch = defineAction({
  name: 'echo.removeSwitch',
  risk: 'delete',
  label: 'Remove a switch',
  description:
    'Removes one Echo switch by its id (from echo_switches), and returns the switches left. Call it when the owner no longer wants that switch.',
  input: z.object({ switchId: SwitchId.describe('The id of the switch, from echo_switches.') }),
  output: Switches,
  mutates: true,
})

export const setSwitch = defineAction({
  name: 'echo.setSwitch',
  label: 'Turn a switch on or off',
  description:
    "Turns one Echo switch on or off from the hub, so the Echo's app shows it too. Call echo_switches first for the id.",
  input: z.object({
    switchId: SwitchId.describe('The id of the switch, from echo_switches.'),
    on: z.boolean().describe('True turns it on, false off.'),
  }),
  output: z.object({ switchId: SwitchId, on: z.boolean() }),
  mutates: true,
})

export const pair = defineAction({
  name: 'echo.pair',
  // Only the hub's own windows: a paired screen never signs in, connects or unpairs (#75).
  hubOnly: true,
  label: 'Pair',
  description:
    "Opens the bridge's pairing window for 15 minutes, so the Echo's app can scan its code. The owner's button only.",
  input: z.object({}),
  output: Status,
  mutates: true,
  tool: false,
  automatable: false,
})

export const forgetPairing = defineAction({
  name: 'echo.forgetPairing',
  // Only the hub's own windows: a paired screen never signs in, connects or unpairs (#75).
  hubOnly: true,
  risk: 'delete',
  label: 'Forget pairing',
  description:
    "Forgets every paired controller and makes a new pairing code: the Echo has to pair again. The owner's button only.",
  input: z.object({}),
  output: Status,
  mutates: true,
  tool: false,
  automatable: false,
})

export const setAdapter = defineAction({
  name: 'echo.setAdapter',
  // The hub machine's own network: only its windows set it (#75).
  hubOnly: true,
  label: 'Pin the bridge to an adapter',
  description:
    "Pins the Echo bridge to one network adapter (mDNS and the Matter socket both), or to every adapter with null, and restarts the bridge. The owner's pick only.",
  input: z.object({
    adapter: AdapterName.nullable().describe(
      'An adapter from echo.status, or null for every adapter.',
    ),
  }),
  output: Status,
  mutates: true,
  tool: false,
  automatable: false,
})

/**
 * The sayings, as an automation's `choice` param lists them, and how many seconds each still
 * waits before `echo.say` can flip it again (0 when it can now). The words the Echo speaks are
 * never here: they live only in the owner's routine on the Echo's side.
 */
export const Sayings = z.object({
  choices: z.array(z.object({ id: SayingId, label: Label })),
  wait: z.record(
    z.string(),
    z
      .int()
      .min(0)
      .max(SAY_EVERY_MS / 1_000),
  ),
})

export const sayings = defineAction({
  name: 'echo.sayings',
  label: 'List the sayings',
  description:
    "The owner's Echo sayings, each with its id and name, and the seconds until each can be said again. Call it when the owner asks about a saying.",
  input: z.object({}),
  output: Sayings,
})

export const addSaying = defineAction({
  name: 'echo.addSaying',
  label: 'Add a saying',
  description:
    "Adds a named saying (a sensor an Echo routine speaks on) and returns the sayings. Only the name: the words live in the owner's routine on the Echo's side. Call it when the owner asks for a new saying.",
  input: z.object({
    label: Label.describe('A short name for the saying, 1 to 40 characters; never the words.'),
  }),
  output: Sayings,
  mutates: true,
})

export const removeSaying = defineAction({
  name: 'echo.removeSaying',
  risk: 'delete',
  label: 'Remove a saying',
  description:
    'Removes one Echo saying by its id (from echo_sayings), and returns the sayings left. Call it when the owner no longer wants that saying.',
  input: z.object({ sayingId: SayingId.describe('The id of the saying, from echo_sayings.') }),
  output: Sayings,
  mutates: true,
})

export const say = defineAction({
  name: 'echo.say',
  label: 'Say it now',
  description:
    "Makes the Echo speak a saying: opens its sensor, then closes it 5 seconds later, so the owner's routine runs. At most once every 30 seconds per saying; a call inside them changes nothing and answers said false with the seconds to wait. Call echo_sayings first for the id.",
  input: z.object({ sayingId: SayingId.describe('The id of the saying, from echo_sayings.') }),
  output: z.object({
    said: z.boolean(),
    retryInSeconds: z
      .int()
      .min(1)
      .max(SAY_EVERY_MS / 1_000)
      .optional()
      .describe('Only when said is false: the seconds until this saying can be said again.'),
  }),
  mutates: true,
})

/** For the portal's widget: counts only. */
export const updated = defineEvent({
  topic: 'echo.updated',
  description:
    'Sent when the switches, the sayings or the paired controllers change, with the counts of switches and controllers.',
  payload: z.object({ switches: z.int().min(0), controllers: z.int().min(0) }),
})

/**
 * A named event (ADR-0026): a paired controller turned a switch on or off. Never sent for the
 * hub's own `echo.setSwitch`, so an automation can't loop through it.
 */
export const switched = defineEvent({
  topic: 'echo.switched',
  description: 'Sent when the Echo (a paired controller) turns a switch on or off.',
  payload: z.object({ switchId: EventId, on: z.boolean(), at: z.iso.datetime() }),
  retain: false,
})

/**
 * A named event (ADR-0026): the hub flipped a saying (`echo.say`), so the owner's routine on the
 * Echo's side speaks. The id and the time only: never the label, never the words.
 */
export const said = defineEvent({
  topic: 'echo.said',
  description: 'Sent when the hub flips a saying for the Echo to speak, with its id.',
  payload: z.object({ sayingId: EventId, at: z.iso.datetime() }),
  retain: false,
})
