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
  type DesktopShow,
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
  KeptPlace,
  type KeptPlaces,
  TOGGLE_KEYS,
  MAX_BELT,
  MAX_KEPT,
  MAX_SLOTS,
  MAX_WIDGETS,
  Monitors,
  MonitorsReport,
  type Scene,
  type ScenePart,
  SlotList,
  SlotView,
  type Slots,
  WidgetId,
} from './settings.ts'
import { defaultOrder } from './order.ts'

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
  | 'scene.keptPlaces'
  | 'hotkeys'
  | 'hotkeys.status'

/**
 * A PATCH of a scene part: the fields given replace the saved ones, the rest stay. The gate takes
 * its monitor only and the belt its order only (ADR-0039): a style or a size is refused.
 */
export const GatePatch = z.strictObject({ monitor: Gate.shape.monitor }).partial()
export const BeltPatch = z.strictObject({ order: BeltOrder.nullable() })
/** The glance list's write from a hub before ADR-0040: read like an old row (setSlots). */
export const OldSlotsPatch = z.strictObject({
  count: z.number().int().min(0).max(MAX_SLOTS).optional(),
  views: z.array(SlotView.nullable()).max(MAX_SLOTS).optional(),
})

/** A value that doesn't fit the store: the message says why. */
export class LayoutError extends Error {
  override name = 'LayoutError'
}

export type KeptErrorCode = 'unknown_portal' | 'kept_full' | 'not_kept'

/**
 * A keep the store refuses (#700): a portal that isn't on with a widget (`unknown_portal`), or a
 * seventh (`kept_full`); or a place for a portal that isn't kept (`not_kept`, ADR-0045). Nothing
 * is written.
 */
export class KeptError extends LayoutError {
  override name = 'KeptError'
  readonly code: KeptErrorCode

  constructor(code: KeptErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

export type DesktopErrorCode =
  'unknown_portal' | 'kept_full' | 'slots_full' | 'no_glance_view' | 'unknown_view'

/**
 * A desktop change the store refuses (ADR-0040): a portal that isn't on with a widget, a seventh
 * kept, a thirteenth at a glance, a glance for a portal with no glance view, or a view it doesn't
 * declare. Nothing is written.
 */
export class DesktopError extends LayoutError {
  override name = 'DesktopError'
  readonly code: DesktopErrorCode

  constructor(code: DesktopErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

/** What a desktop change saved for its portal: where it sits, and its glance view if it has one. */
export interface DesktopPlace {
  show: DesktopShow
  view: string | null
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

/** Entries one by one: an empty or bad one, or a later one of the same portal, is dropped alone. */
const listOf = (entries: readonly unknown[]): SlotView[] => {
  const out: SlotView[] = []
  for (const entry of entries) {
    if (out.length >= MAX_SLOTS) break
    const parsed = SlotView.safeParse(entry)
    if (parsed.success && !out.some((e) => e.portal === parsed.data.portal)) out.push(parsed.data)
  }
  return out
}

/**
 * The glance list (ADR-0040). A row from before it, `{ count, views }`, reads as its first
 * `count` views (all of them when the count doesn't fit); nothing is migrated, the list is
 * written at the next change.
 */
const readSlotList = (raw: unknown): SlotView[] => {
  if (Array.isArray(raw)) return listOf(raw)
  const row = fields(raw)
  const views = Array.isArray(row.views) ? row.views : []
  return listOf(views.slice(0, field(z.number().int().min(0), row.count, views.length)))
}

const sameStrings = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((w, i) => w === b[i])

const readFocus = (raw: unknown): Focus => ({
  open: field(FocusOpen, fields(raw).open, DEFAULT_SCENE.focus.open),
})

/** The kept ids (#700) read one by one: a stale id or a repeat is dropped alone; six at most. */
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

/** The kept bodies' places (ADR-0045), entry by entry: a bad id or a place past a bound goes. */
const readKeptPlaces = (raw: unknown): KeptPlaces => readMap(KeptPlace, raw)

/**
 * Forgets a body's place as it is let go, in the caller's transaction (ADR-0045), so a body kept
 * again opens where the shell puts a new one. Writes only when there was one.
 */
function dropPlace(tx: Tx, id: string, stamp: string): void {
  const places = readKeptPlaces(readSync(tx, 'scene.keptPlaces'))
  if (!(id in places)) return
  const rest = Object.fromEntries(Object.entries(places).filter(([w]) => w !== id))
  writeSync(tx, 'scene.keptPlaces', rest, stamp)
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
   * (`scene.mode` isn't read at all). The one rule for what sits on the desktop (ADR-0040): the
   * kept ids and the glance tiles are those of portals on, in the portal order, and a kept
   * portal's tile is left out; the saved rows keep the rest.
   */
  scene(portals: readonly string[]): Promise<Scene> {
    return this.#run((tx) => {
      const on = new Set(portals)
      const saved = (readBeltOrder(readSync(tx, 'scene.belt')) ?? []).filter((w) => on.has(w))
      const rest = defaultOrder(
        portals.filter((w) => !saved.includes(w)),
        readMap(Cluster, readSync(tx, 'clusters')),
      )
      const order = [...saved, ...rest]
      const rank = (w: string) => order.indexOf(w)
      const kept = readKept(readSync(tx, 'scene.kept'))
        .filter((w) => on.has(w))
        .sort((a, b) => rank(a) - rank(b))
      const views = readSlotList(readSync(tx, 'scene.slots'))
        .filter((e) => on.has(e.portal) && !kept.includes(e.portal))
        .sort((a, b) => rank(a.portal) - rank(b.portal))
      return {
        mode: DEFAULT_SCENE.mode,
        gate: readGate(readSync(tx, 'scene.gate')),
        belt: { limit: MAX_BELT, order },
        slots: { count: views.length, views },
        focus: readFocus(readSync(tx, 'scene.focus')),
        kept: { ids: kept },
      }
    })
  }

  /**
   * Puts one portal on the desktop or takes it off (ADR-0040), in one transaction over both rows,
   * so a change from the hub and one from a body (the kept route) never undo each other. `off`
   * removes it from both lists; `glance` adds or updates its entry (the `view` given, else the
   * entry's own while the portal still declares it, else its first glance view) and lets go of
   * its body; `full` keeps its body and leaves its entry as it was. `known` are the portals on
   * with a widget; `off` for a portal already saved works whatever it is. `glanceViews` are a
   * portal's declared glance view ids. Each refusal writes nothing, and asking for what is already
   * so writes nothing.
   */
  setDesktop(
    widget: string,
    show: DesktopShow,
    view: string | undefined,
    known: readonly string[],
    glanceViews: (portal: string) => readonly string[],
    at = new Date(),
  ): Promise<DesktopPlace> {
    return this.#run((tx) => {
      const id = check(WidgetId, widget)
      if (view !== undefined && show !== 'glance') {
        throw new LayoutError('Layout setting: a view goes with glance only.')
      }
      const list = readSlotList(readSync(tx, 'scene.slots'))
      const kept = readKept(readSync(tx, 'scene.kept'))
      const entry = list.find((e) => e.portal === id)
      const isKept = kept.includes(id)
      if (!known.includes(id) && !(show === 'off' && (entry !== undefined || isKept))) {
        throw new DesktopError('unknown_portal', `Not a portal on with a widget: ${id}.`)
      }
      let nextList = list.filter((e) => e.portal !== id)
      let nextKept = kept.filter((w) => w !== id)
      let place: DesktopPlace = { show: 'off', view: null }
      if (show === 'glance') {
        const declared = glanceViews(id)
        const first = declared[0]
        if (first === undefined) {
          throw new DesktopError('no_glance_view', `${id} has no glance view.`)
        }
        if (view !== undefined && !declared.includes(view)) {
          throw new DesktopError('unknown_view', `${id} has no glance view called ${view}.`)
        }
        if (entry === undefined && list.length >= MAX_SLOTS) {
          const names = list.map((e) => e.portal).join(', ')
          throw new DesktopError(
            'slots_full',
            `${String(MAX_SLOTS)} portals are already at a glance: ${names}.`,
          )
        }
        const chosen =
          view ?? (entry !== undefined && declared.includes(entry.view) ? entry.view : first)
        // In its place when it had one, else last.
        nextList =
          entry === undefined
            ? [...list, { portal: id, view: chosen }]
            : list.map((e) => (e.portal === id ? { portal: id, view: chosen } : e))
        place = { show: 'glance', view: chosen }
      } else if (show === 'full') {
        if (!isKept && kept.length >= MAX_KEPT) {
          // The saved ids, a portal that is off among them, so the owner sees which to let go.
          throw new DesktopError(
            'kept_full',
            `${String(MAX_KEPT)} portals are already kept open: ${kept.join(', ')}.`,
          )
        }
        nextList = list
        nextKept = isKept ? kept : [...kept, id]
        place = { show: 'full', view: entry?.view ?? null }
      }
      const stamp = at.toISOString()
      const keys = (l: readonly SlotView[]) => l.map((e) => `${e.portal}:${e.view}`)
      if (!sameStrings(keys(nextList), keys(list))) {
        writeSync(tx, 'scene.slots', check(SlotList, nextList), stamp)
      }
      if (!sameStrings(nextKept, kept)) {
        writeSync(tx, 'scene.kept', check(Kept, { ids: nextKept }), stamp)
      }
      // Off or at a glance lets its body go, and with it its place (ADR-0045).
      if (show !== 'full') dropPlace(tx, id, stamp)
      return place
    })
  }

  /**
   * Keeps a portal's body open beside the console, or lets it go (#700). It reads, changes this
   * one id and writes in one transaction, so a keep from the hub and one from a body, in either
   * order, leave both. `known` are the portals that may be kept: on, with a widget. A keep refuses
   * a portal not known and a seventh; a let-go of a saved id always works, so a portal that is off
   * can be let go, and a let-go forgets its place (ADR-0045) in the same transaction. Asking for
   * what is already so writes nothing. Returns the saved row, whole.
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
      const stamp = at.toISOString()
      writeSync(tx, 'scene.kept', check(Kept, { ids: next }), stamp)
      if (!kept) dropPlace(tx, id, stamp)
      return next
    })
  }

  /**
   * The saved places of the kept portals among `ids` (ADR-0045), read entry by entry: one that
   * doesn't fit is left out, as is a portal not in `ids`.
   */
  keptPlaces(ids: readonly string[]): Promise<KeptPlaces> {
    return this.#run((tx) => {
      const saved = readKeptPlaces(readSync(tx, 'scene.keptPlaces'))
      return Object.fromEntries(Object.entries(saved).filter(([w]) => ids.includes(w)))
    })
  }

  /**
   * Saves where the owner locked a kept body, or forgets it (null), in one transaction with the
   * kept ids it checks (ADR-0045). A portal that isn't kept is refused (`not_kept`, or
   * `unknown_portal` when it isn't on with a widget either), writing nothing; a portal kept and
   * since switched off still takes one. The saved row holds places of kept portals only: a stale
   * entry goes at the next write. Returns the saved places.
   */
  setKeptPlace(
    widget: string,
    place: KeptPlace | null,
    known: readonly string[],
    at = new Date(),
  ): Promise<KeptPlaces> {
    return this.#run((tx) => {
      const id = check(WidgetId, widget)
      const value = check(KeptPlace.nullable(), place)
      const ids = readKept(readSync(tx, 'scene.kept'))
      if (!ids.includes(id)) {
        if (!known.includes(id)) {
          throw new KeptError('unknown_portal', `Not a portal on with a widget: ${id}.`)
        }
        throw new KeptError('not_kept', `${id} isn't kept open, so it has no place to save.`)
      }
      const saved = readKeptPlaces(readSync(tx, 'scene.keptPlaces'))
      const next: KeptPlaces = Object.fromEntries(
        Object.entries(saved).filter(([w]) => w !== id && ids.includes(w)),
      )
      if (value !== null) next[id] = value
      writeSync(tx, 'scene.keptPlaces', next, at.toISOString())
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
   * Replaces the glance list whole (ADR-0040): the list itself, checked (a portal once, twelve at
   * most), or a `{ count, views }` body from a hub built before it, read like an old row (its
   * first `count` views, the empty ones and a portal's repeat dropped; a count alone cuts the
   * shown entries). Such a hub saw only the answer's tiles, so with `known` (the portals on with a
   * widget) the saved entries it couldn't see, a kept or off portal's, stay: "Let go" still
   * returns a portal to its glance. A list body replaces every entry. Answers the saved list in
   * the `{ count, views }` shape such a hub parses.
   */
  setSlots(patch: unknown, at = new Date(), known?: readonly string[]): Promise<Slots> {
    return this.#run((tx) => {
      let list: SlotView[]
      if (Array.isArray(patch)) list = check(SlotList, patch)
      else {
        const p = check(OldSlotsPatch, patch)
        const saved = readSlotList(readSync(tx, 'scene.slots'))
        const kept = readKept(readSync(tx, 'scene.kept'))
        const hidden =
          known === undefined
            ? []
            : saved.filter((e) => kept.includes(e.portal) || !known.includes(e.portal))
        const shown = p.views ?? saved.filter((e) => !hidden.includes(e))
        // The caller's entries first, so one of a hidden portal's wins over its saved one.
        list = listOf([...shown.slice(0, p.count ?? shown.length), ...hidden])
      }
      writeSync(tx, 'scene.slots', list, at.toISOString())
      return { count: list.length, views: list }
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
  /** The portals on with a widget, for an old slots body (LayoutStore.setSlots). */
  known?: readonly string[],
): Promise<unknown> {
  switch (part) {
    case 'gate':
      return store.setGate(body, at)
    case 'belt':
      return store.setBelt(body, at)
    case 'slots':
      return store.setSlots(body, at, known)
    case 'focus':
      return store.setFocus(body, at)
  }
}
