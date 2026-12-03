// The layout's settings (#294): each portal's cluster, what the shell last reported about the
// monitors, and the desktop scene. Each is one `settings` row (owner "layout"), read field by
// field the way the voice setting is: a row that doesn't fit reads as its default. Keys are the
// shell's hashes: nothing else about a monitor (no device path, no name) is kept.
// The console in the scene is the only desktop (ADR-0039): the rows only widget windows used
// (places, locks, sizes, compact, the dock, the last tidy's order) stay in the database unread.
import { PLUGIN_ID } from '@silas/sdk'
import { z } from 'zod'

/** Setup and monitor keys are the shell's: short hashes. */
export const Key = z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/)

export const WidgetId = z.string().max(64).regex(PLUGIN_ID)

/** More than any desk has; a report with more is refused, so nothing downstream loops long. */
export const MAX_MONITORS = 16
export const MAX_WIDGETS = 200

/**
 * The dock and the compact choice as `GET /v1/layout` still answers them, fixed (ADR-0039): a hub
 * or shell built before it parses the answer unchanged. Neither is a setting any more.
 */
export interface Dock {
  monitor: 'primary'
  edge: 'right'
  gap: 0
}
export const DEFAULT_DOCK: Dock = { monitor: 'primary', edge: 'right', gap: 0 }

export const Cluster = z.enum(['home', 'body', 'mind'])
export type Cluster = z.infer<typeof Cluster>
export const CLUSTER_ORDER: readonly Cluster[] = ['home', 'body', 'mind']

/**
 * Core's default table (docs/design/v1-screens.md, section 2): the house and what is in it under
 * home, the owner's own body under body, everything else under mind ("Mind & tools"). A portal
 * that isn't here goes to body, so a new portal adds its line; the owner can move any of them.
 */
export const DEFAULT_CLUSTERS: Readonly<Record<string, Cluster>> = {
  hue: 'home',
  ring: 'home',
  echo: 'home',
  presence: 'home',
  'red-light': 'home',
  meal: 'body',
  weight: 'body',
  whoop: 'body',
  physique: 'body',
  'quit-that': 'body',
  amazon: 'mind',
  deals: 'mind',
  github: 'mind',
  people: 'mind',
  photos: 'mind',
  todo: 'mind',
  usage: 'mind',
}

export const Clusters = z.record(WidgetId, Cluster)
export type Clusters = z.infer<typeof Clusters>

export const clusterOf = (widget: string, saved: Clusters): Cluster =>
  saved[widget] ?? DEFAULT_CLUSTERS[widget] ?? 'body'

/** Logical pixels; a work area up to 100000 on a side. */
const Extent = z.number().positive().max(100_000)

export const Monitor = z.strictObject({
  key: Key,
  primary: z.boolean(),
  work: z.strictObject({ w: Extent, h: Extent }),
  scale: z.number().positive().max(16),
})
export type Monitor = z.infer<typeof Monitor>

/** What the shell reports: the setup's key and each monitor, as it sees them now. */
export const MonitorsReport = z.strictObject({
  setup: Key,
  monitors: z.array(Monitor).min(1).max(MAX_MONITORS),
})
export type MonitorsReport = z.infer<typeof MonitorsReport>

export const Monitors = MonitorsReport.extend({ updatedAt: z.string() })
export type Monitors = z.infer<typeof Monitors>

/** See `Dock`: answered fixed, never read or written. */
export interface Compact {
  default: 'on'
  widgets: Record<string, never>
}
export const DEFAULT_COMPACT: Compact = { default: 'on', widgets: {} }

/**
 * The desktop scene (#387, ADR-0030): the gate's monitor, the portal order, the glance slots and
 * how a focus view opens. One `settings` row each. Ids and enums only: the monitor is the shell's
 * hashed key or "primary", never a name. Since ADR-0039 the scene is the only mode and the console
 * the only look: whatever a `scene.mode` or `scene.gate` row holds reads as these, and the door's
 * and classic gate's sizes and the belt's limit are answered fixed (below) and never written.
 */
export const SceneMode = z.enum(['scene'])
export type SceneMode = z.infer<typeof SceneMode>

/** The belt's old limit, answered fixed so an older reader parses it: the order is never cut. */
export const MAX_BELT = 12
/** The most portals at a glance (ADR-0040): four rows of three tiles. */
export const MAX_SLOTS = 12

/** The console (#694, ADR-0038, ADR-0039): a status strip, a rail of portals and a pane. */
export const GateStyle = z.enum(['console'])
export type GateStyle = z.infer<typeof GateStyle>

/**
 * The gate as a reader gets it. Only the monitor is a setting; `doorScale`, `idleSize` and
 * `entryScale` are the old looks' sizes, answered with these fixed values so the hub, the shell
 * and the scene page built before ADR-0039 parse it unchanged.
 */
export const Gate = z.strictObject({
  monitor: z.union([z.literal('primary'), Key]),
  corner: z.literal('bottom-left'),
  style: GateStyle,
  doorScale: z.literal(1),
  idleSize: z.literal(620),
  entryScale: z.literal(1.11),
})
export type Gate = z.infer<typeof Gate>

/**
 * The portal order the owner saved (the belt's, ADR-0039 decision 4), or null while it derives
 * from the clusters and the names. A portal is in it once.
 */
export const BeltOrder = z
  .array(WidgetId)
  .max(MAX_WIDGETS)
  .refine((ids) => new Set(ids).size === ids.length, 'a portal is in the belt once')

/** A view id as the portal declares it (#388): a short id, never text. */
export const ViewId = Key

export const SlotView = z.strictObject({ portal: WidgetId, view: ViewId })
export type SlotView = z.infer<typeof SlotView>

/**
 * The portals at a glance (ADR-0040), as the `scene.slots` row holds them: an ordered list of
 * `{ portal, view }`, no empty entry, a portal once, twelve at most. A row from before it,
 * `{ count, views }`, reads as its first `count` views (store.ts `readSlotList`).
 */
export const SlotList = z
  .array(SlotView)
  .max(MAX_SLOTS)
  .refine((l) => new Set(l.map((e) => e.portal)).size === l.length, 'a portal is at a glance once')

/**
 * The glance tiles as a reader gets them, in the shape every reader parses: `views` are the
 * entries of portals on and not kept, in the portal order, never null; `count` is their number.
 */
export const Slots = z.strictObject({
  count: z.number().int().min(0).max(MAX_SLOTS),
  views: z.array(SlotView).max(MAX_SLOTS),
})
export type Slots = z.infer<typeof Slots>

export const FocusOpen = z.enum(['hover', 'click'])
export const Focus = z.strictObject({ open: FocusOpen })
export type Focus = z.infer<typeof Focus>

/**
 * Bodies kept open beside the console (#700, ADR-0038 decision 6, ADR-0040): the portals at Full,
 * each once, at most six. It changes one portal at a time through `PUT /v1/layout/<portal>/kept`
 * or `/desktop` (store.ts `setKept`, `setDesktop`), never by replacing the part, so a keep from
 * the hub and one from a body never undo each other.
 */
export const MAX_KEPT = 6
export const KeptIds = z
  .array(WidgetId)
  .max(MAX_KEPT)
  .refine((ids) => new Set(ids).size === ids.length, 'a portal is kept once')
export const Kept = z.strictObject({ ids: KeptIds })
export type Kept = z.infer<typeof Kept>

/** The farthest a kept body's saved place is from its monitor's corner, in logical pixels. */
export const MAX_PLACE = 20_000
/**
 * Where the owner locked a kept body (ADR-0046): its window's top-left in whole logical pixels
 * from the gate monitor's work area's top-left. The shell measures and keeps it on screen; core
 * only remembers it (`PUT /v1/layout/<portal>/kept/place`).
 */
export const KeptPlace = z.strictObject({
  x: z.number().int().min(0).max(MAX_PLACE),
  y: z.number().int().min(0).max(MAX_PLACE),
})
export type KeptPlace = z.infer<typeof KeptPlace>
/** The `scene.keptPlaces` row: a place per kept portal; letting a body go removes its place. */
export type KeptPlaces = Record<string, KeptPlace>

/**
 * Where one portal sits on the desktop (ADR-0040): `off` is in neither list, `glance` is in the
 * slots and not kept, `full` is kept (its slots entry left as it was).
 */
export const DesktopShow = z.enum(['off', 'glance', 'full'])
export type DesktopShow = z.infer<typeof DesktopShow>

/**
 * What a reader gets: the mode and the style fixed; the portal order as every portal on, the saved
 * order first, never cut (`limit` is answered fixed, MAX_BELT); the glance tiles and the kept ids
 * of the portals on, in the portal order, a kept portal's tile left out (ADR-0040; the saved rows
 * keep the others).
 */
export interface Scene {
  mode: SceneMode
  gate: Gate
  belt: { limit: number; order: string[] }
  slots: Slots
  focus: Focus
  kept: Kept
}

// Proposed by #385 (docs/design/desktop-scene.md, sections 4 and 13); the scene and the console
// only since ADR-0039.
export const DEFAULT_SCENE = {
  mode: 'scene',
  gate: {
    monitor: 'primary',
    corner: 'bottom-left',
    style: 'console',
    doorScale: 1,
    idleSize: 620,
    entryScale: 1.11,
  },
  belt: { limit: MAX_BELT, order: null },
  // Nothing at a glance until the owner picks it (ADR-0040).
  slots: { count: 0, views: [] },
  focus: { open: 'click' },
  kept: { ids: [] },
} as const satisfies {
  mode: SceneMode
  gate: Gate
  belt: { limit: number; order: null }
  slots: Slots
  focus: Focus
  kept: Kept
}

/**
 * The part a `PATCH /v1/layout/scene/<part>` or `cli layout scene set <part>` names. The mode is
 * not one since ADR-0039, and `kept` is not one: it changes one portal at a time
 * (`PUT /v1/layout/<portal>/kept`, `cli layout keep`).
 */
export const ScenePart = z.enum(['gate', 'belt', 'slots', 'focus'])
export type ScenePart = z.infer<typeof ScenePart>

// --- Hotkeys (#504): one row, `hotkeys`, an object a later key joins with its own default (the
// findings box, #505), so a row saved before it still reads. The toggle's Win+Shift+W is the
// shell's own and isn't a setting; the shell reports whether each one registered.

/** Modifiers, then one key, as the shell's global shortcut parses them ("Super" is Windows). */
export const HotkeyKeys = z
  .string()
  .max(64)
  .regex(
    /^((super|shift|ctrl|control|alt)\+){1,4}(space|[a-z0-9]|key[a-z]|digit[0-9]|f([1-9]|1[0-9]|2[0-4])|backquote|minus|equal|comma|period|slash|semicolon|quote)$/i,
    'modifiers and a key, such as Super+Shift+Space',
  )
  // Shift alone would take a capital letter from every app.
  .refine((s) => /(^|\+)(super|ctrl|control|alt)\+/i.test(s), 'Super, Ctrl or Alt, and a key')

/**
 * Keys as the shell reads them, to compare two settings: lower case, Control as Ctrl, KeyF as F,
 * Digit1 as 1, and the modifiers sorted ("Shift+Super+KeyF" is "shift+super+f").
 */
export function hotkeyChord(keys: string): string {
  const parts = keys.toLowerCase().split('+')
  const key = (parts.pop() ?? '').replace(/^(?:key|digit)([a-z0-9])$/, '$1')
  const mods = [...new Set(parts.map((m) => (m === 'control' ? 'ctrl' : m)))].sort()
  return [...mods, key].join('+')
}

/** The shell's own show-or-hide keys for the widgets, which neither setting may take. */
export const TOGGLE_KEYS = 'Super+Shift+W'

export const Hotkeys = z.strictObject({ bar: HotkeyKeys, finding: HotkeyKeys })
export type Hotkeys = z.infer<typeof Hotkeys>
export const HotkeysPatch = Hotkeys.partial()
export const DEFAULT_HOTKEYS: Hotkeys = { bar: 'Super+Shift+Space', finding: 'Super+Shift+F' }

/** What the shell reports for each: registered, or held by another app. */
export const HotkeyState = z.enum(['ok', 'taken'])
export type HotkeyState = z.infer<typeof HotkeyState>
// The finding box's (#505) is optional, so a shell from before it still reports.
export const HotkeysReport = z.strictObject({
  bar: HotkeyState,
  toggle: HotkeyState,
  finding: HotkeyState.optional(),
})
/** null: not reported yet, or the keys changed since the shell last did. */
export interface HotkeyStatus {
  bar: HotkeyState | null
  toggle: HotkeyState | null
  finding: HotkeyState | null
  updatedAt: string | null
}
