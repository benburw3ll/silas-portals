// Silas's two desktop tools (#977, ADR-0049 decision 8): `assistant.desktop` reads the console's
// tiles and the glance views each running portal offers; `assistant.setTiles` saves a whole new
// list of tiles, through the same store write and scene announcement as the hub's route. Tiles
// only: kept bodies, the rail's order, hotkeys and themes are not reachable from here. From the
// desktop prompt the write is held like any other and shown as the tiles it would leave
// (`tilesPreview`), built by core from the exact input and what is saved now. No AI. Logs hold
// portal and view ids and counts only.
import {
  ActionError,
  defineAction,
  implement,
  sceneOf,
  type ActionImpl,
  type PluginDef,
} from '@silas/sdk'
import { z } from 'zod'
import { MAX_SLOTS, SlotList, type Scene, type SlotView } from '../layout/settings.ts'
import { LayoutError, setScenePart, type LayoutStore } from '../layout/store.ts'
import type { Logger } from '../log.ts'
import { toolName } from '../plugins/tools.ts'
import { DESKTOP_ACTION, SET_TILES_ACTION } from './prompt.ts'

/** A tile as Silas and the owner read it: the ids to pass, and the names to say. */
const Tile = z.object({
  portal: z.string(),
  portalName: z.string(),
  view: z.string(),
  viewTitle: z.string(),
})
type Tile = z.infer<typeof Tile>

export const desktopAction = defineAction({
  name: DESKTOP_ACTION,
  label: 'See the desktop tiles',
  description:
    "The console's tiles on the desktop now (`tiles`, in the order they are drawn) and the " +
    'glance views each running portal offers (`offers`: `portal` and `view` are the ids to ' +
    `pass to ${toolName(SET_TILES_ACTION)}; \`kept\` is true for a portal whose full body is ` +
    'kept open, which has no tile while it is). Read it before changing the tiles.',
  input: z.object({}),
  output: z.object({
    tiles: z.array(Tile),
    offers: z.array(
      z.object({
        portal: z.string(),
        portalName: z.string(),
        kept: z.boolean(),
        views: z.array(z.object({ view: z.string(), title: z.string() })),
      }),
    ),
    max: z.int(),
  }),
  automatable: false,
})

const TileIn = z.object({
  portal: z.string().describe('The portal’s id'),
  view: z.string().describe('One of that portal’s glance view ids'),
})

export const setTilesAction = defineAction({
  name: SET_TILES_ACTION,
  label: 'Desktop tiles',
  description:
    "Sets the console's tiles on the desktop: pass the WHOLE new list, every tile that should " +
    `be there after the change, with ids from ${toolName(DESKTOP_ACTION)}. To add one, pass ` +
    'the tiles there now plus the new one; to remove one, pass the rest; to swap a view, pass ' +
    `the portal with its other view. At most ${String(MAX_SLOTS)} tiles, a portal once. The ` +
    'tiles are drawn in the portal order whatever the order here. Only when the owner asks ' +
    'for it in this message. The answer holds the list `before` and `after`: to put it back, ' +
    'pass `before` again.',
  input: z.object({
    tiles: z
      .array(TileIn)
      .max(MAX_SLOTS)
      .refine(
        (l) => new Set(l.map((e) => e.portal)).size === l.length,
        'a portal can be a tile once',
      )
      .describe('The whole new list of tiles'),
  }),
  output: z.object({ before: z.array(Tile), after: z.array(Tile) }),
  mutates: true,
  automatable: false,
})

/** What the two tools read and the one write they make. */
export interface DesktopTools {
  /** The layout store; read at call time. */
  store: () => LayoutStore
  /** The portals on with a widget, as the scene reads them (and any stand-ins). */
  portals: () => readonly string[]
  /** A running portal's name and glance views; null for one this core doesn't run. */
  views: (
    portal: string,
  ) => { name: string; views: readonly { id: string; label: string }[] } | null
  /** Announces the scene after a change, as the layout routes do (`publishScene`). */
  publish: (scene: Scene) => void
  log: Logger
}

/** How a tile of the list a plan shows differs from what is on the desktop now. */
export type TileMark = 'new' | 'changed' | 'removed' | 'unknown'

/** The tiles a `setTiles` call would leave, as the plan's checklist draws them (#977). */
export interface TilesPreview {
  kind: 'tiles'
  tiles: (Tile & { mark: TileMark | null })[]
}

const named = (deps: DesktopTools, e: SlotView): Tile => {
  const known = deps.views(e.portal)
  return {
    portal: e.portal,
    portalName: known?.name ?? e.portal,
    view: e.view,
    viewTitle: known?.views.find((v) => v.id === e.view)?.label ?? e.view,
  }
}

/** Why a list can't be saved, in one plain line; null when it can. */
function refusal(deps: DesktopTools, list: readonly SlotView[], kept: readonly string[]) {
  const on = new Set(deps.portals())
  for (const e of list) {
    const known = on.has(e.portal) ? deps.views(e.portal) : null
    if (known === null) return `no running portal with a widget has the id "${e.portal}"`
    if (!known.views.some((v) => v.id === e.view)) {
      return `${known.name} offers no glance view "${e.view}"`
    }
    if (kept.includes(e.portal)) {
      return `${known.name} is kept open as a full body, so it has no tile: the owner lets it go first`
    }
  }
  return null
}

/**
 * The plan's picture of a held `setTiles` call: the tiles it would leave, in the order the console
 * draws them (the scene's portal order, whatever the call's order, #993), each marked against what is on
 * the desktop now, then the ones it removes, in that order too. An entry that can't
 * be saved (no such portal or view) is marked `unknown`, so the owner sees it before Save. Null
 * when the input isn't a tile list at all.
 */
export async function tilesPreview(
  deps: DesktopTools,
  input: unknown,
): Promise<TilesPreview | null> {
  const parsed = setTilesAction.input.safeParse(input)
  if (!parsed.success) return null
  const scene = await deps.store().scene(deps.portals())
  // The console's own portal order (the saved one, then the derived), as it draws the tiles.
  const order = scene.belt.order
  // A portal this core doesn't run has no place in the order: after the rest, as given.
  const place = (e: SlotView) => {
    const i = order.indexOf(e.portal)
    return i < 0 ? order.length : i
  }
  const drawn = (l: readonly SlotView[]) => l.toSorted((a, b) => place(a) - place(b))
  const now = drawn(scene.slots.views)
  const next = drawn(parsed.data.tiles)
  const mark = (e: SlotView): TileMark | null => {
    if (refusal(deps, [e], scene.kept.ids) !== null) return 'unknown'
    const was = now.find((n) => n.portal === e.portal)
    return was === undefined ? 'new' : was.view === e.view ? null : 'changed'
  }
  return {
    kind: 'tiles',
    tiles: [
      ...next.map((e) => ({ ...named(deps, e), mark: mark(e) })),
      ...now
        .filter((n) => !next.some((e) => e.portal === n.portal))
        .map((n) => ({ ...named(deps, n), mark: 'removed' as const })),
    ],
  }
}

/** What chat memory keeps of a saved `setTiles` (#977): the list before, so "put it back" can. */
export function tilesNote(output: unknown): string | null {
  const parsed = setTilesAction.output.safeParse(output)
  if (!parsed.success) return null
  const ids = (l: readonly Tile[]) => l.map((t) => `${t.portal}/${t.view}`).join(', ') || 'none'
  return `the tiles before: ${ids(parsed.data.before)}; now: ${ids(parsed.data.after)}`
}

export function desktopActions(deps: DesktopTools): ActionImpl[] {
  const read = implement(desktopAction, async () => {
    const scene = await deps.store().scene(deps.portals())
    return {
      tiles: scene.slots.views.map((e) => named(deps, e)),
      offers: deps.portals().flatMap((portal) => {
        const known = deps.views(portal)
        if (known === null || known.views.length === 0) return []
        return [
          {
            portal,
            portalName: known.name,
            kept: scene.kept.ids.includes(portal),
            views: known.views.map((v) => ({ view: v.id, title: v.label })),
          },
        ]
      }),
      max: MAX_SLOTS,
    }
  })
  const write = implement(setTilesAction, async ({ tiles }) => {
    const store = deps.store()
    const known = deps.portals()
    const before = await store.scene(known)
    // The same checks as the stored list's own (a portal once, twelve at most), then the views.
    const list = SlotList.safeParse(tiles)
    if (!list.success) {
      const why = list.error.issues.map((i) => i.message).join('; ')
      throw new ActionError('invalid_tiles', `That list can't be saved: ${why}.`, 422)
    }
    const why = refusal(deps, list.data, before.kept.ids)
    if (why !== null)
      throw new ActionError('invalid_tiles', `That list can't be saved: ${why}.`, 422)
    try {
      // The route's own write: the entries of portals that are off or kept stay saved behind it.
      await setScenePart(
        store,
        'slots',
        { count: list.data.length, views: list.data },
        new Date(),
        known,
      )
    } catch (err) {
      if (err instanceof LayoutError) throw new ActionError('invalid_tiles', err.message, 422)
      throw err
    }
    const after = await store.scene(known)
    deps.publish(after)
    deps.log.info(
      { before: before.slots.views.length, after: after.slots.views.length },
      'Silas set the desktop tiles',
    )
    return {
      before: before.slots.views.map((e) => named(deps, e)),
      after: after.slots.views.map((e) => named(deps, e)),
    }
  })
  return [read, write]
}

/**
 * What the desktop prompt's plans take from these tools (confirm/plan.ts): the picture of a held
 * `setTiles` call for the checklist, and what chat memory keeps of a saved one. Null for every
 * other action.
 */
export const desktopPlanHooks = (deps: DesktopTools) => ({
  show: async (action: string, input: unknown): Promise<unknown> =>
    action === SET_TILES_ACTION ? await tilesPreview(deps, input) : null,
  remember: (action: string, output: unknown): string | null =>
    action === SET_TILES_ACTION ? tilesNote(output) : null,
})

/** The tools' reads over a core's own parts: the running portals with a widget and their views. */
export function desktopTools(parts: {
  store: () => LayoutStore
  plugins: () => readonly PluginDef[]
  widgets: ReadonlySet<string>
  publish: (scene: Scene) => void
  log: Logger
}): DesktopTools {
  const find = (id: string) => parts.plugins().find((p) => p.manifest.id === id)
  return {
    store: parts.store,
    portals: () =>
      parts
        .plugins()
        .map((p) => p.manifest.id)
        .filter((id) => parts.widgets.has(id)),
    views: (portal) => {
      const plugin = find(portal)
      if (plugin === undefined) return null
      const { glance } = sceneOf(plugin.manifest.scene, parts.widgets.has(portal))
      return {
        name: plugin.manifest.name,
        views: glance.map((v) => ({ id: v.id, label: v.label })),
      }
    },
    publish: parts.publish,
    log: parts.log.child({ component: 'desktop' }),
  }
}
