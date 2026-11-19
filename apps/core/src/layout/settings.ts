// The layout's settings (#294): the dock, each widget's cluster, and what the shell last reported
// about the monitors and the widgets' sizes. Each is one `settings` row (owner "layout"), read
// field by field the way the voice setting is: a row that doesn't fit reads as its default.
// Keys are the shell's hashes: nothing else about a monitor (no device path, no name) is kept.
import { PLUGIN_ID } from '@silas/sdk'
import { z } from 'zod'

/**
 * Setup and monitor keys are the shell's: short hashes, or "legacy" for the v0.1 places imported
 * at each widget's cutover, which the shell still reads (apps/desktop/src-tauri/src/layout.rs).
 */
export const Key = z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/)
/** Well past any desktop, so a bad number is refused rather than saved. */
export const Coordinate = z.number().min(-100_000).max(100_000)

export const WidgetId = z.string().max(64).regex(PLUGIN_ID)

/** More than any desk has; a report with more is refused, so nothing downstream loops long. */
export const MAX_MONITORS = 16
export const MAX_WIDGETS = 200

/** The margin from the work area's edges, in logical pixels; the shell uses the same. */
export const EDGE = 8

export const Edge = z.enum(['left', 'right'])
export type Edge = z.infer<typeof Edge>

export const Dock = z.strictObject({
  monitor: z.union([z.literal('primary'), Key]),
  edge: Edge,
  /** The space between widgets and between columns; the frames carry their own shadow room. */
  gap: z.number().int().min(0).max(64),
})
export type Dock = z.infer<typeof Dock>

export const DEFAULT_DOCK: Dock = { monitor: 'primary', edge: 'right', gap: 0 }

export const Cluster = z.enum(['home', 'body', 'mind'])
export type Cluster = z.infer<typeof Cluster>
export const CLUSTER_ORDER: readonly Cluster[] = ['home', 'body', 'mind']

/** Core's default table (docs/design/v1-screens.md, section 2); a new portal goes to body. */
export const DEFAULT_CLUSTERS: Readonly<Record<string, Cluster>> = {
  hue: 'home',
  ring: 'home',
  meal: 'body',
  weight: 'body',
  whoop: 'body',
  physique: 'body',
  'quit-that': 'body',
  gratitude: 'mind',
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

/** A widget's size as the shell fitted it, in logical pixels (widget_fit's 40 to 2000). */
export const Size = z.strictObject({
  w: z.number().min(40).max(2000),
  h: z.number().min(40).max(2000),
})
export type Size = z.infer<typeof Size>

export const Sizes = z.record(WidgetId, Size)
export type Sizes = z.infer<typeof Sizes>

/** The last tidy's order, so the next keeps it. */
export const Order = z.array(WidgetId).max(MAX_WIDGETS)

/**
 * Compact widgets (#295): one line until the mouse is over them. Core keeps two values, the
 * default and each widget's override; the UI decides which widgets declare a compact view.
 */
export const CompactValue = z.enum(['on', 'off'])
export type CompactValue = z.infer<typeof CompactValue>

export const Compact = z.strictObject({
  default: CompactValue,
  /** A widget missing here follows the default. */
  widgets: z.record(WidgetId, CompactValue),
})
export type Compact = z.infer<typeof Compact>

export const DEFAULT_COMPACT: Compact = { default: 'on', widgets: {} }

/**
 * The desktop scene (#387, ADR-0030): the mode, the gate, the belt, the glance slots and how a
 * focus view opens. One `settings` row each, like the dock's. Ids, numbers and enums only: the
 * monitor is the shell's hashed key or "primary", never a name.
 */
export const SceneMode = z.enum(['windows', 'scene'])
export type SceneMode = z.infer<typeof SceneMode>

export const MAX_BELT = 12
export const MAX_SLOTS = 6

/**
 * How the gate is drawn (#593, docs/design/desktop-scene.md section 15): the tower door, or the
 * classic ring as it was before 2026-11-16, or the console (#694, ADR-0038): a status strip, a
 * rail of portals and a pane, with no size of its own. The default stays the door.
 */
export const GateStyle = z.enum(['door', 'classic', 'console'])
export type GateStyle = z.infer<typeof GateStyle>

export const Gate = z.strictObject({
  monitor: z.union([z.literal('primary'), Key]),
  corner: z.literal('bottom-left'),
  style: GateStyle,
  /** The door's size, as a share of its 760 by 1000 logical px. The door style only. */
  doorScale: z.number().min(0.8).max(1.2),
  /** Logical pixels. The classic style only. */
  idleSize: z.number().int().min(400).max(900),
  /** How much the gate grows when entered, about its bottom-left anchor. Classic only. */
  entryScale: z.number().min(1).max(1.5),
})
export type Gate = z.infer<typeof Gate>

/** The order the owner saved, or null while it derives from the clusters and the last tidy. */
export const BeltOrder = z
  .array(WidgetId)
  .max(MAX_WIDGETS)
  .refine((ids) => new Set(ids).size === ids.length, 'a portal is in the belt once')

export const BeltRow = z.strictObject({
  limit: z.number().int().min(1).max(MAX_BELT),
  order: BeltOrder.nullable(),
})
export type BeltRow = z.infer<typeof BeltRow>

/** A view id as the portal declares it (#388): a short id, never text. */
export const ViewId = Key

export const SlotView = z.strictObject({ portal: WidgetId, view: ViewId })
export type SlotView = z.infer<typeof SlotView>

export const Slots = z.strictObject({
  count: z.number().int().min(0).max(MAX_SLOTS),
  views: z.array(SlotView.nullable()).max(MAX_SLOTS),
})
export type Slots = z.infer<typeof Slots>

export const FocusOpen = z.enum(['hover', 'click'])
export const Focus = z.strictObject({ open: FocusOpen })
export type Focus = z.infer<typeof Focus>

/**
 * Bodies kept open beside the console (#700, ADR-0038 decision 6): the owner's ordered list of
 * portals, each once, at most four. It changes one portal at a time through
 * `PUT /v1/layout/<portal>/kept` (store.ts `setKept`), never by replacing the part, so a keep from
 * the hub and one from a body never undo each other.
 */
export const MAX_KEPT = 4
export const KeptIds = z
  .array(WidgetId)
  .max(MAX_KEPT)
  .refine((ids) => new Set(ids).size === ids.length, 'a portal is kept once')
export const Kept = z.strictObject({ ids: KeptIds })
export type Kept = z.infer<typeof Kept>

/**
 * What a reader gets: the belt's order derived, filtered to the portals on, and cut to the limit;
 * the kept ids filtered to the portals on, in the saved order (the saved row keeps the others).
 */
export interface Scene {
  mode: SceneMode
  gate: Gate
  belt: { limit: number; order: string[] }
  slots: Slots
  focus: Focus
  kept: Kept
}

// Proposed by #385, confirmed in the design page (docs/design/desktop-scene.md, sections 4 and 13).
export const DEFAULT_SCENE = {
  mode: 'windows',
  gate: {
    monitor: 'primary',
    corner: 'bottom-left',
    style: 'door',
    doorScale: 1,
    idleSize: 620,
    entryScale: 1.11,
  },
  belt: { limit: 6, order: null },
  slots: { count: 3, views: [null, null, null] },
  focus: { open: 'click' },
  kept: { ids: [] },
} as const satisfies {
  mode: SceneMode
  gate: Gate
  belt: BeltRow
  slots: Slots
  focus: Focus
  kept: Kept
}

/**
 * The part a `PATCH /v1/layout/scene/<part>` or `cli layout scene set <part>` names. `kept` is
 * not one: it changes one portal at a time (`PUT /v1/layout/<portal>/kept`, `cli layout keep`).
 */
export const ScenePart = z.enum(['mode', 'gate', 'belt', 'slots', 'focus'])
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
