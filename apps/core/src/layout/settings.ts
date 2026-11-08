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
