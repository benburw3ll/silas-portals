// Widget layout (M2.5): where each widget window sits and whether it's locked. The shell owns the
// geometry (which monitors exist, what a setup is, what to do when one goes); core only keeps
// what it's given, so the arrangement survives restarts and lives with the rest of the data.
import { PLUGIN_ID } from '@widgetbutler/sdk'
import { desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '../db/client.ts'
import { layoutLocks, layoutPositions } from '../db/schema/core.ts'

/** The setup v0.1's positions are kept under, in v0.1's own coordinates (import-legacy.ts). */
export const LEGACY_SETUP = 'legacy'

/** Setup and monitor keys are the shell's: short hashes, or "legacy". */
const Key = z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/)
/** Well past any desktop, so a bad number is refused rather than saved. */
const Coordinate = z.number().min(-100_000).max(100_000)

export const WidgetId = z.string().max(64).regex(PLUGIN_ID)

export const Position = z.strictObject({ setup: Key, monitor: Key, x: Coordinate, y: Coordinate })
export type Position = z.infer<typeof Position>

export interface SavedPosition extends Position {
  updatedAt: string
}

export interface WidgetLayout {
  widget: string
  locked: boolean
  /** One per setup it has been placed in, newest first. */
  positions: SavedPosition[]
}

/** A widget is locked until it's unlocked, as in v0.1 (shared/lock-lib.ps1). */
export const LOCKED_BY_DEFAULT = true

export class LayoutStore {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  /** Every widget with a saved position or lock, by id. */
  async list(): Promise<WidgetLayout[]> {
    const positions = await this.#db.orm
      .select()
      .from(layoutPositions)
      .orderBy(desc(layoutPositions.updatedAt))
    const locks = await this.#db.orm.select().from(layoutLocks)
    const byWidget = new Map<string, WidgetLayout>()
    const entry = (widget: string): WidgetLayout => {
      let e = byWidget.get(widget)
      if (e === undefined) {
        e = { widget, locked: LOCKED_BY_DEFAULT, positions: [] }
        byWidget.set(widget, e)
      }
      return e
    }
    for (const { widget, ...p } of positions) entry(widget).positions.push(p)
    for (const l of locks) entry(l.widget).locked = l.locked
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
}
