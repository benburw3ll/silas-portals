// Tidy (#294): every widget in one column down the dock's edge of the dock's monitor, a second
// column inward when the first is full. Pure: the shell measures (monitors, sizes), core decides.
// Coordinates are logical pixels from the work area's top-left, as layout_positions holds them.
import {
  CLUSTER_ORDER,
  clusterOf,
  EDGE,
  type Clusters,
  type Dock,
  type Monitor,
  type Monitors,
  type Sizes,
} from './settings.ts'

export interface TidyInput {
  dock: Dock
  monitors: Pick<Monitors, 'setup' | 'monitors'> | null
  sizes: Sizes
  clusters: Clusters
  /** The last tidy's order. */
  order: readonly string[]
  widgets: readonly string[]
}

export interface TidyPlace {
  widget: string
  x: number
  y: number
}

export interface TidyResult {
  setup: string
  monitor: string
  places: TidyPlace[]
  /** Widgets left where they are: no size reported, or too big for any column left. */
  skipped: string[]
}

/** The shell hasn't reported any monitors, so there is nowhere to put anything. */
export class NoMonitorsError extends Error {
  override name = 'NoMonitorsError'
  constructor() {
    super('No monitors reported yet: start the shell once on this home.')
  }
}

/** The dock's monitor: the one whose key matches, else the primary, else the first. */
export function dockMonitor(dock: Dock, monitors: readonly Monitor[]): Monitor | undefined {
  return (
    (dock.monitor === 'primary' ? undefined : monitors.find((m) => m.key === dock.monitor)) ??
    monitors.find((m) => m.primary) ??
    monitors[0]
  )
}

/** Cluster (home, body, mind), then the last tidy's order, then name. */
export function tidyOrder(
  widgets: readonly string[],
  clusters: Clusters,
  order: readonly string[],
): string[] {
  const rank = (w: string) => CLUSTER_ORDER.indexOf(clusterOf(w, clusters))
  const last = (w: string) => {
    const i = order.indexOf(w)
    return i === -1 ? Number.MAX_SAFE_INTEGER : i
  }
  return [...new Set(widgets)].sort(
    (a, b) => rank(a) - rank(b) || last(a) - last(b) || a.localeCompare(b),
  )
}

/** Logical pixels to whole hundredths. */
const c = (n: number) => Math.round(n * 100)

export function tidy(input: TidyInput): TidyResult {
  const monitors = input.monitors?.monitors ?? []
  const monitor = dockMonitor(input.dock, monitors)
  if (input.monitors === null || monitor === undefined) throw new NoMonitorsError()
  const { edge } = input.dock
  // In whole hundredths of a logical pixel (the shell's rounding), so sums never drift apart.
  const space = c(input.dock.gap)
  const left = c(EDGE)
  const top = c(EDGE)
  const right = c(monitor.work.w) - c(EDGE)
  const bottom = c(monitor.work.h) - c(EDGE)
  const places: TidyPlace[] = []
  const skipped: string[] = []
  // `inset` is how far the current column's outer side sits from the dock edge's margin.
  let inset = 0
  let width = 0
  let y = top
  for (const widget of tidyOrder(input.widgets, input.clusters, input.order)) {
    const reported = input.sizes[widget]
    // Too tall for any column, or no size at all: left where it is, and the column goes on.
    if (reported === undefined || c(reported.h) > bottom - top) {
      skipped.push(widget)
      continue
    }
    const w = c(reported.w)
    const h = c(reported.h)
    if (y > top && y + h > bottom) {
      inset += width + space
      width = 0
      y = top
    }
    if (left + inset + w > right) {
      skipped.push(widget)
      continue
    }
    const x = edge === 'left' ? left + inset : right - inset - w
    places.push({ widget, x: x / 100, y: y / 100 })
    width = Math.max(width, w)
    y += h + space
  }
  return { setup: input.monitors.setup, monitor: monitor.key, places, skipped }
}
