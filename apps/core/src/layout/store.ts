// The desktop's layout (M2.5 #294, #387): each portal's cluster, the monitors the shell reports,
// the desktop scene's settings and the hotkeys. The shell measures and places: it owns the
// geometry (which monitors exist, what to do when one goes) and reports the monitors here. Core
// decides and remembers, so the arrangement survives restarts.
// The console in the scene is the only desktop (ADR-0039): the rows widget windows used (places
// and locks in their tables; the `dock`, `sizes`, `order` and `compact` settings) and the
// `scene.mode` row stay in the database, untouched and unread. Nothing is migrated or deleted.
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'
import {
  BeltOrder,
  Cluster,
  type Clusters,
  clusterOf,
  DEFAULT_HOTKEYS,
  DEFAULT_SCENE,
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
  TOGGLE_KEYS,
  MAX_BELT,
  MAX_KEPT,
  MAX_WIDGETS,
  Monitors,
  MonitorsReport,
  type Scene,
  type ScenePart,
  SlotView,
  Slots,
  WidgetId,
} from './settings.ts'
import { tidyOrder } from './tidy.ts'

export { WidgetId } from './settings.ts'

/**
 * A portal in `GET /v1/layout`'s `widgets`: its cluster. `locked` and `positions` are what widget
 * windows used, answered fixed (locked, no places) so a hub or shell built before ADR-0039
 * parses it unchanged.
 */
export interface WidgetLayout {
  widget: string
  locked: true
  /** Its cluster: the saved one, else core's default (settings.ts). */
  cluster: Cluster
  positions: []
}

const OWNER = 'layout'
type SettingKey =
  | 'clusters'
  | 'monitors'
  | 'scene.gate'
  | 'scene.belt'
  | 'scene.slots'
  | 'scene.focus'
  | 'scene.kept'
  | 'hotkeys'
  | 'hotkeys.status'

/**
 * A PATCH of a scene part: the fields given replace the saved ones, the rest stay. The gate takes
 * its monitor only and the belt its order only (ADR-0039): a style or a size is refused.
 */
export const GatePatch = z.strictObject({ monitor: Gate.shape.monitor }).partial()
export const BeltPatch = z.strictObject({ order: BeltOrder.nullable() })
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

/** Hundredths, as the shell's from_physical rounds. */
const round = (n: number) => Math.round(n * 100) / 100

/**
 * A map row read entry by entry: an entry that doesn't fit (a stale widget id, a value past a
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

const readMonitors = (raw: unknown): Monitors | null => {
  const parsed = Monitors.safeParse(raw)
  return parsed.success ? parsed.data : null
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

/**
 * The gate: only its monitor is read. A saved `door` or `classic` style and the old sizes
 * (`doorScale`, `idleSize`, `entryScale`) stay in the row and read as the console's fixed values
 * (ADR-0039), so no saved row can make the answer leave the new shape.
 */
const readGate = (raw: unknown): Gate => ({
  ...DEFAULT_SCENE.gate,
  monitor: field(Gate.shape.monitor, fields(raw).monitor, DEFAULT_SCENE.gate.monitor),
})

/** The saved portal order, or null; a saved `limit` stays in the row, unread (ADR-0039). */
const readBeltOrder = (raw: unknown): string[] | null =>
  field(BeltOrder.nullable(), fields(raw).order, null)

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

  /**
   * Each portal given (the ones on with a widget) and each with a saved cluster, by id, with its
   * cluster. Reads the clusters row only: never the places, locks or sizes widget windows left.
   */
  async list(portals: readonly string[]): Promise<WidgetLayout[]> {
    const clusters = await this.clusters()
    const entry = (widget: string): WidgetLayout => {
      return { widget, locked: true, cluster: clusterOf(widget, clusters), positions: [] }
    }
    const ids = [...new Set([...portals, ...Object.keys(clusters)])]
    return ids.sort((a, b) => a.localeCompare(b)).map(entry)
  }

  // --- Settings: one JSON row each. Reads are forgiving (what doesn't fit reads as its default);
  // writes are checked before anything is written. Each runs in one synchronous transaction, so
  // two at once can't undo each other.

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

  #patchMap<T>(key: 'clusters', entry: z.ZodType<T>, widget: string, value: T, at: Date) {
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

  // --- The desktop scene (#387, ADR-0030, ADR-0039). It never touches the clusters, or the rows
  // widget windows left.

  /**
   * The scene as a reader gets it. `portals` are the portals on in this core that have a widget:
   * the portal order is every one of them, the saved order first, then the rest by cluster and
   * name, never cut. The saved order itself is kept whole, so a portal switched off comes back in
   * its place. The mode reads as the scene and the gate as the console whatever is saved
   * (`scene.mode` isn't read at all).
   */
  scene(portals: readonly string[]): Promise<Scene> {
    return this.#run((tx) => {
      const on = new Set(portals)
      const saved = (readBeltOrder(readSync(tx, 'scene.belt')) ?? []).filter((w) => on.has(w))
      const rest = tidyOrder(
        portals.filter((w) => !saved.includes(w)),
        readMap(Cluster, readSync(tx, 'clusters')),
      )
      return {
        mode: DEFAULT_SCENE.mode,
        gate: readGate(readSync(tx, 'scene.gate')),
        belt: { limit: MAX_BELT, order: [...saved, ...rest] },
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

  /**
   * Sets the gate's monitor: "primary" or a key from the shell's last report (never a name). A
   * style or a size is refused, as is any other key, writing nothing. The saved row's other
   * fields (an old style or size) stay as they were, unread. Returns the gate as read.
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
      const row = { ...fields(readSync(tx, 'scene.gate')), ...p }
      writeSync(tx, 'scene.gate', row, at.toISOString())
      return readGate(row)
    })
  }

  /**
   * Saves the portal order; null goes back to the derived one. A limit is refused, writing
   * nothing; a saved one stays in the row, unread. Answers `{ limit, order }` with the limit
   * fixed, as the hub built before ADR-0039 parses it.
   */
  setBelt(patch: unknown, at = new Date()): Promise<{ limit: number; order: string[] | null }> {
    return this.#run((tx) => {
      const { order } = check(BeltPatch, patch)
      const row = { ...fields(readSync(tx, 'scene.belt')), order }
      writeSync(tx, 'scene.belt', row, at.toISOString())
      return { limit: MAX_BELT, order }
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
}

/**
 * One scene part from a PATCH body or `cli layout scene set <part> <json>`: the same schemas
 * either way, so neither can save what the other refuses. Rejects with a LayoutError, writing
 * nothing, on a value that doesn't fit.
 */
export function setScenePart(
  store: LayoutStore,
  part: ScenePart,
  body: unknown,
  at = new Date(),
): Promise<unknown> {
  switch (part) {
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
