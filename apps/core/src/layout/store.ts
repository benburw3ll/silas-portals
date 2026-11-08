// Widget layout (M2.5, #294): where each widget window sits, whether it's locked, and the layout's
// settings (the dock, each widget's cluster). The shell measures and moves: it owns the geometry
// (which monitors exist, what a setup is, what to do when one goes) and reports the monitors and
// each widget's size here. Core decides and remembers: it keeps what it's given, so the
// arrangement survives restarts, and computes a tidy column from it (tidy.ts).
import { and, desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '../db/client.ts'
import { layoutLocks, layoutPositions, settings } from '../db/schema/core.ts'
import {
  Cluster,
  type Clusters,
  clusterOf,
  type Compact,
  CompactValue,
  Coordinate,
  DEFAULT_COMPACT,
  DEFAULT_DOCK,
  Dock,
  Key,
  MAX_WIDGETS,
  Monitors,
  MonitorsReport,
  Order,
  Size,
  type Sizes,
  WidgetId,
} from './settings.ts'
import { tidy, type TidyResult } from './tidy.ts'

export { WidgetId } from './settings.ts'

export const Position = z.strictObject({ setup: Key, monitor: Key, x: Coordinate, y: Coordinate })
export type Position = z.infer<typeof Position>

export interface SavedPosition extends Position {
  updatedAt: string
}

export interface WidgetLayout {
  widget: string
  locked: boolean
  /** Its cluster: the saved one, else core's default (settings.ts). */
  cluster: Cluster
  /** One per setup it has been placed in, newest first. */
  positions: SavedPosition[]
}

/** A widget is locked until it's unlocked, as in v0.1 (shared/lock-lib.ps1). */
export const LOCKED_BY_DEFAULT = true

const OWNER = 'layout'
type SettingKey = 'dock' | 'clusters' | 'monitors' | 'sizes' | 'order' | 'compact'

/** A value that doesn't fit the store: the message says why. */
export class LayoutError extends Error {
  override name = 'LayoutError'
}

function check<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new LayoutError(`Layout setting: ${issue?.message ?? 'invalid'}.`)
  }
  return parsed.data
}

/** Hundredths, as the shell's from_physical rounds, so sums of sizes stay exact enough to compare. */
const round = (n: number) => Math.round(n * 100) / 100

/**
 * A map row read entry by entry: an entry that doesn't fit (a stale widget id, a size past a
 * bound changed later) is dropped alone, so it never takes the owner's other choices with it.
 */
function readMap<T>(entry: z.ZodType<T>, raw: unknown): Record<string, T> {
  const out: Record<string, T> = {}
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out
  for (const [widget, value] of Object.entries(raw)) {
    if (Object.keys(out).length >= MAX_WIDGETS) break
    const parsed = entry.safeParse(value)
    if (WidgetId.safeParse(widget).success && parsed.success) out[widget] = parsed.data
  }
  return out
}

type Tx = Parameters<Parameters<Db['orm']['transaction']>[0]>[0]

function readSync(tx: Tx, key: SettingKey): unknown {
  const [row] = tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.owner, OWNER), eq(settings.key, key)))
    .all()
  return row?.value
}

function writeSync(tx: Tx, key: SettingKey, value: unknown, updatedAt: string): void {
  tx.insert(settings)
    .values({ owner: OWNER, key, value, updatedAt })
    .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
    .run()
}

const readDock = (raw: unknown): Dock => {
  const parsed = Dock.safeParse(raw)
  return parsed.success ? parsed.data : { ...DEFAULT_DOCK }
}
const readMonitors = (raw: unknown): Monitors | null => {
  const parsed = Monitors.safeParse(raw)
  return parsed.success ? parsed.data : null
}
/** Field by field: a bad default reads as on, a bad widget entry is dropped alone. */
const readCompact = (raw: unknown): Compact => {
  const row: { default?: unknown; widgets?: unknown } =
    typeof raw === 'object' && raw !== null ? raw : {}
  const parsed = CompactValue.safeParse(row.default)
  return {
    default: parsed.success ? parsed.data : DEFAULT_COMPACT.default,
    widgets: readMap(CompactValue, row.widgets),
  }
}
const readOrder = (raw: unknown): string[] => {
  const parsed = Order.safeParse(raw)
  return parsed.success ? parsed.data : []
}

export class LayoutStore {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  /** Every widget with a saved position, lock, cluster or reported size, by id. */
  async list(): Promise<WidgetLayout[]> {
    const positions = await this.#db.orm
      .select()
      .from(layoutPositions)
      .orderBy(desc(layoutPositions.updatedAt))
    const locks = await this.#db.orm.select().from(layoutLocks)
    const clusters = await this.clusters()
    const sizes = await this.sizes()
    const byWidget = new Map<string, WidgetLayout>()
    const entry = (widget: string): WidgetLayout => {
      let e = byWidget.get(widget)
      if (e === undefined) {
        e = {
          widget,
          locked: LOCKED_BY_DEFAULT,
          cluster: clusterOf(widget, clusters),
          positions: [],
        }
        byWidget.set(widget, e)
      }
      return e
    }
    for (const { widget, ...p } of positions) entry(widget).positions.push(p)
    for (const l of locks) entry(l.widget).locked = l.locked
    for (const widget of [...Object.keys(clusters), ...Object.keys(sizes)]) entry(widget)
    return [...byWidget.values()].sort((a, b) => a.widget.localeCompare(b.widget))
  }

  async positions(widget: string): Promise<SavedPosition[]> {
    const rows = await this.#db.orm
      .select()
      .from(layoutPositions)
      .where(eq(layoutPositions.widget, widget))
    return rows.map(({ setup, monitor, x, y, updatedAt }) => ({ setup, monitor, x, y, updatedAt }))
  }

  async savePosition(widget: string, p: Position, at = new Date()): Promise<SavedPosition> {
    const saved = { ...p, updatedAt: at.toISOString() }
    await this.#db.orm
      .insert(layoutPositions)
      .values({ widget, ...saved })
      .onConflictDoUpdate({
        target: [layoutPositions.setup, layoutPositions.widget],
        set: { monitor: saved.monitor, x: saved.x, y: saved.y, updatedAt: saved.updatedAt },
      })
    return saved
  }

  /** The saved lock; undefined when the widget has never been locked or unlocked. */
  async lock(widget: string): Promise<boolean | undefined> {
    const [row] = await this.#db.orm
      .select()
      .from(layoutLocks)
      .where(eq(layoutLocks.widget, widget))
    return row?.locked
  }

  async setLocked(widget: string, locked: boolean, at = new Date()): Promise<void> {
    const updatedAt = at.toISOString()
    await this.#db.orm
      .insert(layoutLocks)
      .values({ widget, locked, updatedAt })
      .onConflictDoUpdate({ target: layoutLocks.widget, set: { locked, updatedAt } })
  }

  // --- Settings: one JSON row each. Reads are forgiving (what doesn't fit reads as its default);
  // writes are checked before anything is written. Each runs in one synchronous transaction, so
  // two at once (the shell reports every widget's size together) can't undo each other.

  /** Runs `body` (synchronous: no promise inside) in one transaction; a throw rejects. */
  #run<T>(body: (tx: Tx) => T): Promise<T> {
    return new Promise((resolve) => {
      let out: T | undefined
      this.#db.orm.transaction(
        (tx) => {
          out = body(tx)
        },
        { behavior: 'immediate' },
      )
      resolve(out as T)
    })
  }

  #patchMap<T>(key: 'clusters' | 'sizes', entry: z.ZodType<T>, widget: string, value: T, at: Date) {
    return this.#run((tx) => {
      const map = readMap(entry, readSync(tx, key))
      if (!(widget in map) && Object.keys(map).length >= MAX_WIDGETS) {
        throw new LayoutError(`Layout setting: more than ${String(MAX_WIDGETS)} widgets.`)
      }
      map[widget] = value
      writeSync(tx, key, map, at.toISOString())
      return value
    })
  }

  dock(): Promise<Dock> {
    return this.#run((tx) => readDock(readSync(tx, 'dock')))
  }

  setDock(dock: unknown, at = new Date()): Promise<Dock> {
    return this.#run((tx) => {
      const value = check(Dock, dock)
      writeSync(tx, 'dock', value, at.toISOString())
      return value
    })
  }

  clusters(): Promise<Clusters> {
    return this.#run((tx) => readMap(Cluster, readSync(tx, 'clusters')))
  }

  /** Rejects with a LayoutError, writing nothing, when the widget or cluster doesn't fit. */
  setCluster(widget: string, cluster: unknown, at = new Date()): Promise<Cluster> {
    return this.#run(() => [check(WidgetId, widget), check(Cluster, cluster)] as const).then(
      ([id, value]) => this.#patchMap('clusters', Cluster, id, value, at),
    )
  }

  /** What the shell last reported; null until it has. */
  monitors(): Promise<Monitors | null> {
    return this.#run((tx) => readMonitors(readSync(tx, 'monitors')))
  }

  setMonitors(report: unknown, at = new Date()): Promise<Monitors> {
    return this.#run((tx) => {
      const r = check(MonitorsReport, report)
      const value: Monitors = {
        setup: r.setup,
        monitors: r.monitors.map((m) => ({
          ...m,
          work: { w: round(m.work.w), h: round(m.work.h) },
        })),
        updatedAt: at.toISOString(),
      }
      writeSync(tx, 'monitors', value, value.updatedAt)
      return value
    })
  }

  sizes(): Promise<Sizes> {
    return this.#run((tx) => readMap(Size, readSync(tx, 'sizes')))
  }

  /** Rejects with a LayoutError, writing nothing, when the widget or size doesn't fit. */
  setSize(widget: string, size: unknown, at = new Date()): Promise<Size> {
    return this.#run(() => [check(WidgetId, widget), check(Size, size)] as const).then(([id, s]) =>
      this.#patchMap('sizes', Size, id, { w: round(s.w), h: round(s.h) }, at),
    )
  }

  /** The compact default and each widget's override (#295); `{ default: 'on', widgets: {} }` at first. */
  compact(): Promise<Compact> {
    return this.#run((tx) => readCompact(readSync(tx, 'compact')))
  }

  /** Sets the default every widget without an override follows; the overrides stay. */
  setCompactDefault(value: unknown, at = new Date()): Promise<Compact> {
    return this.#run((tx) => {
      const next = { ...readCompact(readSync(tx, 'compact')), default: check(CompactValue, value) }
      writeSync(tx, 'compact', next, at.toISOString())
      return next
    })
  }

  /**
   * Sets one widget's override, or clears it with null so the widget follows the default again.
   * The other widgets' entries stay. Rejects with a LayoutError, writing nothing, on a bad value.
   */
  setCompact(widget: string, value: unknown, at = new Date()): Promise<Compact> {
    return this.#run((tx) => {
      const id = check(WidgetId, widget)
      const v = value === null ? null : check(CompactValue, value)
      const current = readCompact(readSync(tx, 'compact'))
      const widgets = Object.fromEntries(Object.entries(current.widgets).filter(([w]) => w !== id))
      if (v !== null) {
        if (Object.keys(widgets).length >= MAX_WIDGETS) {
          throw new LayoutError(`Layout setting: more than ${String(MAX_WIDGETS)} widgets.`)
        }
        widgets[id] = v
      }
      const next: Compact = { default: current.default, widgets }
      writeSync(tx, 'compact', next, at.toISOString())
      return next
    })
  }

  order(): Promise<string[]> {
    return this.#run((tx) => readOrder(readSync(tx, 'order')))
  }

  /**
   * Tidies the given widgets (default: every widget with a reported size) for the setup the shell
   * last reported, and saves every place and the order. It reads and writes in one transaction, so
   * a monitor report can't land in between, and a failure part-way saves none of it; a missing
   * monitor report throws NoMonitorsError before any write. Locks are not touched.
   */
  tidy(widgets?: readonly string[], at = new Date()): Promise<TidyResult> {
    return this.#run((tx) => {
      const sizes = readMap(Size, readSync(tx, 'sizes'))
      const previous = readOrder(readSync(tx, 'order'))
      const result = tidy({
        dock: readDock(readSync(tx, 'dock')),
        monitors: readMonitors(readSync(tx, 'monitors')),
        sizes,
        clusters: readMap(Cluster, readSync(tx, 'clusters')),
        order: previous,
        widgets: widgets ?? Object.keys(sizes),
      })
      const updatedAt = at.toISOString()
      for (const p of result.places) {
        const place = check(Position, {
          setup: result.setup,
          monitor: result.monitor,
          x: p.x,
          y: p.y,
        })
        tx.insert(layoutPositions)
          .values({ widget: p.widget, ...place, updatedAt })
          .onConflictDoUpdate({
            target: [layoutPositions.setup, layoutPositions.widget],
            set: { monitor: place.monitor, x: place.x, y: place.y, updatedAt },
          })
          .run()
      }
      // This tidy's order first, then the rest of the last one, so a widget left out keeps its turn.
      const placed = result.places.map((p) => p.widget)
      const order = [...placed, ...previous.filter((w) => !placed.includes(w))]
      writeSync(tx, 'order', order.slice(0, MAX_WIDGETS), updatedAt)
      return result
    })
  }
}
