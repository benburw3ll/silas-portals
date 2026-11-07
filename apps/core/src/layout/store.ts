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
  Clusters,
  clusterOf,
  Coordinate,
  DEFAULT_DOCK,
  Dock,
  Key,
  MAX_WIDGETS,
  Monitors,
  MonitorsReport,
  Order,
  Size,
  Sizes,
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
type SettingKey = 'dock' | 'clusters' | 'monitors' | 'sizes' | 'order'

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

export class LayoutStore {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  /** Every widget with a saved position, lock or cluster, by id. */
  async list(): Promise<WidgetLayout[]> {
    const positions = await this.#db.orm
      .select()
      .from(layoutPositions)
      .orderBy(desc(layoutPositions.updatedAt))
    const locks = await this.#db.orm.select().from(layoutLocks)
    const clusters = await this.clusters()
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
    for (const widget of Object.keys(clusters)) entry(widget)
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

  // --- Settings: one JSON row each. Reads are forgiving (a row that doesn't fit is its default);
  // writes are checked before anything is written.

  async #read(key: SettingKey): Promise<unknown> {
    const [row] = await this.#db.orm
      .select({ value: settings.value })
      .from(settings)
      .where(and(eq(settings.owner, OWNER), eq(settings.key, key)))
    return row?.value
  }

  async #write(key: SettingKey, value: unknown, at: Date): Promise<void> {
    const updatedAt = at.toISOString()
    await this.#db.orm
      .insert(settings)
      .values({ owner: OWNER, key, value, updatedAt })
      .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
  }

  /** Changes one entry of a map row in one transaction, so two reports at once both land. */
  #patchMap<T>(
    key: 'clusters' | 'sizes',
    schema: z.ZodType<Record<string, T>>,
    widget: string,
    value: T,
    at: Date,
  ): void {
    this.#db.orm.transaction(
      (tx) => {
        const [row] = tx
          .select({ value: settings.value })
          .from(settings)
          .where(and(eq(settings.owner, OWNER), eq(settings.key, key)))
          .all()
        const parsed = schema.safeParse(row?.value)
        const map: Record<string, T> = parsed.success ? { ...parsed.data } : {}
        if (!(widget in map) && Object.keys(map).length >= MAX_WIDGETS) {
          throw new LayoutError(`Layout setting: more than ${String(MAX_WIDGETS)} widgets.`)
        }
        map[widget] = value
        const updatedAt = at.toISOString()
        tx.insert(settings)
          .values({ owner: OWNER, key, value: map, updatedAt })
          .onConflictDoUpdate({
            target: [settings.owner, settings.key],
            set: { value: map, updatedAt },
          })
          .run()
      },
      { behavior: 'immediate' },
    )
  }

  async dock(): Promise<Dock> {
    const parsed = Dock.safeParse(await this.#read('dock'))
    return parsed.success ? parsed.data : { ...DEFAULT_DOCK }
  }

  async setDock(dock: unknown, at = new Date()): Promise<Dock> {
    const value = check(Dock, dock)
    await this.#write('dock', value, at)
    return value
  }

  async clusters(): Promise<Clusters> {
    const parsed = Clusters.safeParse(await this.#read('clusters'))
    return parsed.success ? parsed.data : {}
  }

  /** Rejects with a LayoutError, writing nothing, when the widget or cluster doesn't fit. */
  setCluster(widget: string, cluster: unknown, at = new Date()): Promise<Cluster> {
    return new Promise((resolve) => {
      const value = check(Cluster, cluster)
      this.#patchMap('clusters', Clusters, check(WidgetId, widget), value, at)
      resolve(value)
    })
  }

  /** What the shell last reported; null until it has. */
  async monitors(): Promise<Monitors | null> {
    const parsed = Monitors.safeParse(await this.#read('monitors'))
    return parsed.success ? parsed.data : null
  }

  async setMonitors(report: unknown, at = new Date()): Promise<Monitors> {
    const value: Monitors = { ...check(MonitorsReport, report), updatedAt: at.toISOString() }
    await this.#write('monitors', value, at)
    return value
  }

  async sizes(): Promise<Sizes> {
    const parsed = Sizes.safeParse(await this.#read('sizes'))
    return parsed.success ? parsed.data : {}
  }

  /** Rejects with a LayoutError, writing nothing, when the widget or size doesn't fit. */
  setSize(widget: string, size: unknown, at = new Date()): Promise<Size> {
    return new Promise((resolve) => {
      const value = check(Size, size)
      this.#patchMap('sizes', Sizes, check(WidgetId, widget), value, at)
      resolve(value)
    })
  }

  async order(): Promise<string[]> {
    const parsed = Order.safeParse(await this.#read('order'))
    return parsed.success ? parsed.data : []
  }

  async setOrder(list: unknown, at = new Date()): Promise<string[]> {
    const value = check(Order, list)
    await this.#write('order', value, at)
    return value
  }

  /**
   * Tidies the given widgets (default: every widget with a reported size) for the setup the shell
   * last reported, and saves the result. Throws NoMonitorsError before any write when there is none.
   */
  async tidy(widgets?: readonly string[], at = new Date()): Promise<TidyResult> {
    const sizes = await this.sizes()
    const result = tidy({
      dock: await this.dock(),
      monitors: await this.monitors(),
      sizes,
      clusters: await this.clusters(),
      order: await this.order(),
      widgets: widgets ?? Object.keys(sizes),
    })
    this.saveTidy(result, at)
    return result
  }

  /**
   * Saves a tidy: every place for its setup and the order, in one transaction, so a failure
   * part-way saves none of it. Locks are not touched.
   */
  saveTidy(result: TidyResult, at = new Date()): void {
    const updatedAt = at.toISOString()
    const order = check(
      Order,
      result.places.map((p) => p.widget),
    )
    this.#db.orm.transaction(
      (tx) => {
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
        tx.insert(settings)
          .values({ owner: OWNER, key: 'order', value: order, updatedAt })
          .onConflictDoUpdate({
            target: [settings.owner, settings.key],
            set: { value: order, updatedAt },
          })
          .run()
      },
      { behavior: 'immediate' },
    )
  }
}
