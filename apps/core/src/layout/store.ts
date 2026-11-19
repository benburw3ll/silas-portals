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
  BeltOrder,
  BeltRow,
  Cluster,
  type Clusters,
  clusterOf,
  type Compact,
  CompactValue,
  Coordinate,
  DEFAULT_COMPACT,
  DEFAULT_DOCK,
  DEFAULT_HOTKEYS,
  DEFAULT_SCENE,
  Dock,
  Focus,
  FocusOpen,
  Gate,
  hotkeyChord,
  HotkeyKeys,
  type Hotkeys,
  HotkeysPatch,
  HotkeysReport,
  HotkeyState,
  type HotkeyStatus,
  Kept,
  Key,
  TOGGLE_KEYS,
  MAX_KEPT,
  MAX_WIDGETS,
  Monitors,
  MonitorsReport,
  Order,
  type Scene,
  type ScenePart,
  SceneMode,
  Size,
  type Sizes,
  SlotView,
  Slots,
  WidgetId,
} from './settings.ts'
import { tidy, tidyOrder, type TidyResult } from './tidy.ts'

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
type SettingKey =
  | 'dock'
  | 'clusters'
  | 'monitors'
  | 'sizes'
  | 'order'
  | 'compact'
  | 'scene.mode'
  | 'scene.gate'
  | 'scene.belt'
  | 'scene.slots'
  | 'scene.focus'
  | 'scene.kept'
  | 'hotkeys'
  | 'hotkeys.status'

/** A PATCH of a scene part: the fields given replace the saved ones, the rest stay. */
export const GatePatch = Gate.partial()
export const BeltPatch = BeltRow.partial()
export const SlotsPatch = Slots.partial()

/** A value that doesn't fit the store: the message says why. */
export class LayoutError extends Error {
  override name = 'LayoutError'
}

/**
 * A keep the store refuses (#700): a portal that isn't on with a widget (`unknown_portal`), or a
 * fifth (`kept_full`). Nothing is written.
 */
export class KeptError extends LayoutError {
  override name = 'KeptError'
  readonly code: 'unknown_portal' | 'kept_full'

  constructor(code: 'unknown_portal' | 'kept_full', message: string) {
    super(message)
    this.code = code
  }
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

// --- The scene's rows (#387), each read field by field: a field that doesn't fit (a row from an
// older build, junk) reads as its default and never takes the others with it.

const fields = (raw: unknown): Record<string, unknown> =>
  typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {}

function field<T>(schema: z.ZodType<T>, value: unknown, fallback: T): T {
  const parsed = schema.safeParse(value)
  return parsed.success ? parsed.data : fallback
}

const readMode = (raw: unknown): SceneMode => field(SceneMode, raw, DEFAULT_SCENE.mode)

const readGate = (raw: unknown): Gate => {
  const row = fields(raw)
  const d = DEFAULT_SCENE.gate
  return {
    monitor: field(Gate.shape.monitor, row.monitor, d.monitor),
    corner: d.corner,
    // A row from before #593 has no style: it reads as the door, every home's default.
    style: field(Gate.shape.style, row.style, d.style),
    doorScale: field(Gate.shape.doorScale, row.doorScale, d.doorScale),
    idleSize: field(Gate.shape.idleSize, row.idleSize, d.idleSize),
    entryScale: field(Gate.shape.entryScale, row.entryScale, d.entryScale),
  }
}

const readBelt = (raw: unknown): BeltRow => {
  const row = fields(raw)
  return {
    limit: field(BeltRow.shape.limit, row.limit, DEFAULT_SCENE.belt.limit),
    order: field(BeltOrder.nullable(), row.order, null),
  }
}

/** Exactly `count` entries: the saved ones in place, padded with empty slots or cut. */
const fitViews = (views: readonly (SlotView | null)[], count: number): (SlotView | null)[] =>
  Array.from({ length: count }, (_, i) => views[i] ?? null)

const readSlots = (raw: unknown): Slots => {
  const row = fields(raw)
  const count = field(Slots.shape.count, row.count, DEFAULT_SCENE.slots.count)
  const saved = Array.isArray(row.views) ? row.views : []
  // An entry that doesn't fit reads as an empty slot; the others keep their place.
  const views = saved.slice(0, count).map((v) => field(SlotView.nullable(), v, null))
  return { count, views: fitViews(views, count) }
}

const readFocus = (raw: unknown): Focus => ({
  open: field(FocusOpen, fields(raw).open, DEFAULT_SCENE.focus.open),
})

/** The kept ids (#700) read one by one: a stale id or a repeat is dropped alone; four at most. */
const readKept = (raw: unknown): string[] => {
  const saved = fields(raw).ids
  const out: string[] = []
  if (!Array.isArray(saved)) return out
  for (const id of saved) {
    if (out.length >= MAX_KEPT) break
    const parsed = WidgetId.safeParse(id)
    if (parsed.success && !out.includes(parsed.data)) out.push(parsed.data)
  }
  return out
}

// The hotkeys (#504), field by field too: a key a later build adds reads as its default here.
const readHotkeys = (raw: unknown): Hotkeys => ({
  bar: field(HotkeyKeys, fields(raw).bar, DEFAULT_HOTKEYS.bar),
  finding: field(HotkeyKeys, fields(raw).finding, DEFAULT_HOTKEYS.finding),
})

const readHotkeyStatus = (raw: unknown): HotkeyStatus => {
  const row = fields(raw)
  return {
    bar: field(HotkeyState.nullable(), row.bar, null),
    toggle: field(HotkeyState.nullable(), row.toggle, null),
    finding: field(HotkeyState.nullable(), row.finding, null),
    updatedAt: field(z.string().nullable(), row.updatedAt, null),
  }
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

  // --- The desktop scene (#387, ADR-0030). None of it touches the places, locks, dock, clusters,
  // compact or tidy rows, so `windows` mode reads and writes exactly as before in either mode.

  /**
   * The scene as a reader gets it. `portals` are the portals on in this core that have a widget:
   * only they appear in the belt, in the saved order, else the order tidy uses (cluster, the last
   * tidy, name), cut to the limit. The saved order itself is kept whole, so raising the limit
   * brings orbs back.
   */
  scene(portals: readonly string[]): Promise<Scene> {
    return this.#run((tx) => {
      const belt = readBelt(readSync(tx, 'scene.belt'))
      const on = new Set(portals)
      const order =
        belt.order ??
        tidyOrder(
          portals,
          readMap(Cluster, readSync(tx, 'clusters')),
          readOrder(readSync(tx, 'order')),
        )
      return {
        mode: readMode(readSync(tx, 'scene.mode')),
        gate: readGate(readSync(tx, 'scene.gate')),
        belt: { limit: belt.limit, order: order.filter((w) => on.has(w)).slice(0, belt.limit) },
        slots: readSlots(readSync(tx, 'scene.slots')),
        focus: readFocus(readSync(tx, 'scene.focus')),
        kept: { ids: readKept(readSync(tx, 'scene.kept')).filter((w) => on.has(w)) },
      }
    })
  }

  /**
   * Keeps a portal's body open beside the console, or lets it go (#700). It reads, changes this
   * one id and writes in one transaction, so a keep from the hub and one from a body, in either
   * order, leave both. `known` are the portals that may be kept: on, with a widget. A keep refuses
   * a portal not known and a fifth; a let-go of a saved id always works, so a portal that is off
   * can be let go. Asking for what is already so writes nothing. Returns the saved row, whole.
   */
  setKept(
    widget: string,
    kept: boolean,
    known: readonly string[],
    at = new Date(),
  ): Promise<string[]> {
    return this.#run((tx) => {
      const id = check(WidgetId, widget)
      const ids = readKept(readSync(tx, 'scene.kept'))
      const saved = ids.includes(id)
      if (!saved && !known.includes(id)) {
        throw new KeptError('unknown_portal', `Not a portal on with a widget: ${id}.`)
      }
      if (kept === saved) return ids
      if (kept && ids.length >= MAX_KEPT) {
        // The saved ids, a portal that is off among them, so the owner sees which to let go.
        throw new KeptError(
          'kept_full',
          `${String(MAX_KEPT)} portals are already kept open: ${ids.join(', ')}.`,
        )
      }
      const next = kept ? [...ids, id] : ids.filter((w) => w !== id)
      writeSync(tx, 'scene.kept', check(Kept, { ids: next }), at.toISOString())
      return next
    })
  }

  /** `windows` or `scene`; a running core restarts to apply it (layout/scene.ts). */
  setMode(mode: unknown, at = new Date()): Promise<SceneMode> {
    return this.#run((tx) => {
      const value = check(SceneMode, mode)
      writeSync(tx, 'scene.mode', value, at.toISOString())
      return value
    })
  }

  /**
   * Merges the fields given into the saved gate. A monitor is "primary" or a key from the shell's
   * last report (never a name); any other key is refused, writing nothing.
   */
  setGate(patch: unknown, at = new Date()): Promise<Gate> {
    return this.#run((tx) => {
      const p = check(GatePatch, patch)
      if (p.monitor !== undefined && p.monitor !== 'primary') {
        const keys = readMonitors(readSync(tx, 'monitors'))?.monitors.map((m) => m.key) ?? []
        if (!keys.includes(p.monitor)) {
          throw new LayoutError('Layout setting: not a monitor the shell last reported.')
        }
      }
      const value = check(Gate, { ...readGate(readSync(tx, 'scene.gate')), ...p })
      writeSync(tx, 'scene.gate', value, at.toISOString())
      return value
    })
  }

  /** Merges the limit or the order given; an order of null goes back to the derived one. */
  setBelt(patch: unknown, at = new Date()): Promise<BeltRow> {
    return this.#run((tx) => {
      const value = check(BeltRow, {
        ...readBelt(readSync(tx, 'scene.belt')),
        ...check(BeltPatch, patch),
      })
      writeSync(tx, 'scene.belt', value, at.toISOString())
      return value
    })
  }

  /**
   * A new count alone pads the saved views with empty slots or cuts them; views given must be
   * exactly the count. A view whose portal is off is kept (the scene shows it as off).
   */
  setSlots(patch: unknown, at = new Date()): Promise<Slots> {
    return this.#run((tx) => {
      const p = check(SlotsPatch, patch)
      const current = readSlots(readSync(tx, 'scene.slots'))
      const count = p.count ?? current.count
      if (p.views !== undefined && p.views.length !== count) {
        throw new LayoutError(`Layout setting: ${String(count)} slots need ${String(count)} views.`)
      }
      const value = check(Slots, { count, views: p.views ?? fitViews(current.views, count) })
      writeSync(tx, 'scene.slots', value, at.toISOString())
      return value
    })
  }

  setFocus(focus: unknown, at = new Date()): Promise<Focus> {
    return this.#run((tx) => {
      const value = check(Focus, focus)
      writeSync(tx, 'scene.focus', value, at.toISOString())
      return value
    })
  }

  /** The command bar's keys (#504) and the finding box's (#505), each its default until changed. */
  hotkeys(): Promise<Hotkeys> {
    return this.#run((tx) => readHotkeys(readSync(tx, 'hotkeys')))
  }

  /** What the shell last reported about each hotkey. */
  hotkeyStatus(): Promise<HotkeyStatus> {
    return this.#run((tx) => readHotkeyStatus(readSync(tx, 'hotkeys.status')))
  }

  /**
   * Merges the keys given into the saved ones, refusing what the shell couldn't parse and the same
   * keys for both. New keys for one make its last report unknown, in the same transaction, until
   * the shell reports.
   */
  setHotkeys(patch: unknown, at = new Date()): Promise<Hotkeys> {
    return this.#run((tx) => {
      const p = check(HotkeysPatch, patch)
      const current = readHotkeys(readSync(tx, 'hotkeys'))
      const value: Hotkeys = { bar: p.bar ?? current.bar, finding: p.finding ?? current.finding }
      const chords = [hotkeyChord(value.bar), hotkeyChord(value.finding)]
      if (chords[0] === chords[1]) {
        throw new LayoutError('The command bar and the finding box need different keys.')
      }
      if (chords.includes(hotkeyChord(TOGGLE_KEYS))) {
        throw new LayoutError(TOGGLE_KEYS + ' shows and hides the widgets: pick other keys.')
      }
      const updatedAt = at.toISOString()
      writeSync(tx, 'hotkeys', value, updatedAt)
      const bar = value.bar !== current.bar
      const finding = value.finding !== current.finding
      if (bar || finding) {
        const status = readHotkeyStatus(readSync(tx, 'hotkeys.status'))
        const forgot = {
          ...status,
          ...(bar ? { bar: null } : {}),
          ...(finding ? { finding: null } : {}),
        }
        writeSync(tx, 'hotkeys.status', forgot, updatedAt)
      }
      return value
    })
  }

  /** The shell's report: whether each hotkey registered, or another app holds it. */
  setHotkeyStatus(report: unknown, at = new Date()): Promise<HotkeyStatus> {
    return this.#run((tx) => {
      const r = check(HotkeysReport, report)
      const value = { ...r, finding: r.finding ?? null, updatedAt: at.toISOString() }
      writeSync(tx, 'hotkeys.status', value, value.updatedAt)
      return value
    })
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

const ModeBody = z.strictObject({ mode: SceneMode })

/**
 * One scene part from a PATCH body or `cli layout scene set <part> <json>`: the same schemas
 * either way, so neither can save what the other refuses. The mode's body is `{ mode }`.
 * Rejects with a LayoutError, writing nothing, on a value that doesn't fit.
 */
export function setScenePart(
  store: LayoutStore,
  part: ScenePart,
  body: unknown,
  at = new Date(),
): Promise<unknown> {
  switch (part) {
    case 'mode':
      return Promise.resolve().then(() => store.setMode(check(ModeBody, body).mode, at))
    case 'gate':
      return store.setGate(body, at)
    case 'belt':
      return store.setBelt(body, at)
    case 'slots':
      return store.setSlots(body, at)
    case 'focus':
      return store.setFocus(body, at)
  }
}
