import type { GlanceView, PortalSizes } from '@silas/sdk'
import { Hono } from 'hono'
import { z } from 'zod'
import { ADMIN, LAYOUT, SCENE } from '../../auth/scopes.ts'
import type { EventBus } from '../../events/bus.ts'
import { publishScene } from '../../layout/scene.ts'
import {
  Cluster,
  DEFAULT_CLUSTERS,
  DEFAULT_COMPACT,
  DEFAULT_DOCK,
  DesktopShow,
  HotkeysReport,
  KeptPlace,
  MonitorsReport,
  ScenePart,
  ViewId,
  WidgetId,
} from '../../layout/settings.ts'
import {
  DesktopError,
  KeptError,
  LayoutError,
  setScenePart,
  type LayoutStore,
} from '../../layout/store.ts'
import type { BriefMark } from '../../coach/brief.ts'
import { requireAnyScope, requireScope, type AuthVariables } from '../middleware/auth.ts'

const KeptBody = z.strictObject({ kept: z.boolean() })
const DesktopBody = z.strictObject({ show: DesktopShow, view: ViewId.optional() })
const ClusterBody = z.strictObject({ cluster: Cluster })
const PlaceBody = z.strictObject({ place: KeptPlace.nullable() })

/** A kept body's largest size in logical pixels, from its manifest's `kept` (ADR-0046). */
export interface KeptSize {
  width: number
  height: number
}

/**
 * A portal's sizes on the desktop as GET /v1/layout answers them in `portalSizes` (ADR-0069,
 * decision 6): its manifest's `sizes`, with the compact body's least width as one number.
 */
export interface PortalSizesAnswer {
  compact: number
  wide: { width: number; height: number }
  tile: 1 | 2
}

/**
 * /v1/layout (admin, the shell and the hub, or `layout`, a paired screen, #75): each portal's
 * cluster, the desktop scene, the hotkeys and what the shell reports about the monitors; the
 * hotkeys' and monitors' writes are admin only. The scene window's one read (ADR-0030) is GET
 * /scene, under its own `scene` scope. Widget windows' routes (places, locks, sizes, compact, the
 * dock, tidy) went with them (ADR-0039): they answer 404.
 */
export function layoutRoutes(
  store: LayoutStore,
  {
    bus,
    portals,
    known = (id) => portals().includes(id),
    views,
    keptSize,
    portalSizes,
    brief,
  }: {
    bus: EventBus
    portals: () => readonly string[]
    /**
     * Whether an id is a portal with a widget, on or off (the compiled-in widgets and the
     * stand-ins), so a cluster is saved only for one: a switched-off portal keeps its cluster.
     * Without it, the portals that are on.
     */
    known?: (id: string) => boolean
    /** A running portal's glance views (GlanceService.views), so the answer names card slots. */
    views?: (portal: string) => readonly GlanceView[] | undefined
    /** A portal's manifest `kept`, when it declares one (ADR-0046). */
    keptSize?: (portal: string) => KeptSize | undefined
    /** A portal's manifest `sizes`, when it declares them (ADR-0069). */
    portalSizes?: (portal: string) => PortalSizes | undefined
    /** The weekly report's mark (#147): whether the desktop chat has an unread brief. */
    brief?: Pick<BriefMark, 'get'>
  },
): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()

  // The scene window's one read (#387, ADR-0030): its own scope or admin, before the admin gate.
  // `bar` is the command bar's keys and whether the shell could register them, for the console's
  // control to say (the owner's finding, 2026-11-20); `state` is null until the shell reports.
  // `brief` says whether the desktop chat has a weekly report not read yet (#147), for the ticker.
  r.get('/scene', requireAnyScope(SCENE, LAYOUT), async (c) =>
    c.json({
      scene: await store.scene(portals()),
      bar: { keys: (await store.hotkeys()).bar, state: (await store.hotkeyStatus()).bar },
      brief: { unread: (await brief?.get())?.unread ?? false },
    }),
  )

  // A paired screen's `layout` (#75) too: it shows and arranges the portals like the hub. The hub
  // shell's own state (its hotkeys, their report and its monitors) stays admin only.
  r.use(requireAnyScope(ADMIN, LAYOUT))
  const hubShell = requireScope(ADMIN)

  // Every scene write is admin's or `layout`'s, and each publishes the retained
  // core.sceneChanged; none restarts core. `mode` isn't a part since ADR-0039, so PATCH
  // /scene/mode answers 404. Before /:widget/..., so "scene" is never read as a widget id.
  r.patch('/scene/:part', async (c) => {
    const part = ScenePart.safeParse(c.req.param('part'))
    if (!part.success) return c.json({ error: 'not_found' }, 404)
    const body: unknown = await c.req.json().catch(() => null)
    try {
      const saved = await setScenePart(store, part.data, body, new Date(), portals())
      publishScene(bus, await store.scene(portals()), new Date())
      return c.json({ [part.data]: saved })
    } catch (err) {
      if (err instanceof LayoutError) {
        return c.json({ error: 'invalid_request', issues: [{ message: err.message }] }, 400)
      }
      throw err
    }
  })

  r.get('/', async (c) =>
    c.json({
      // Each portal's cluster; `locked` and `positions` fixed, and the dock and compact as their
      // defaults, so a hub or shell built before ADR-0039 parses it unchanged. None of them is
      // read from the rows widget windows left.
      widgets: await store.list(portals()),
      dock: DEFAULT_DOCK,
      monitors: await store.monitors(),
      // For a widget with nothing saved yet: its cluster is this, else body.
      defaultClusters: DEFAULT_CLUSTERS,
      compact: DEFAULT_COMPACT,
      // #387: the desktop scene, as GET /scene answers it, with which slots hold a card (ADR-0032).
      scene: await sceneWithCards(),
      // ADR-0069: the sizes each portal on with a body declares, by id, so the shell sizes the
      // pane, the grown console and the tiles without reading a manifest.
      portalSizes: portalSizesOf(portals()),
      // #504: the command bar's keys, and whether the shell could register each hotkey.
      hotkeys: await store.hotkeys(),
      hotkeyStatus: await store.hotkeyStatus(),
    }),
  )

  // #504: the owner's keys for the command bar (the hub), and the shell's report of each hotkey.
  // A change to the bar's keys or to its report publishes the scene, so the console's command bar
  // control reads them again.
  r.patch('/hotkeys', hubShell, async (c) => {
    try {
      const hotkeys = await store.setHotkeys(await c.req.json().catch(() => null))
      publishScene(bus, await store.scene(portals()), new Date(), true)
      return c.json({ hotkeys })
    } catch (err) {
      if (err instanceof LayoutError) {
        return c.json({ error: 'invalid_request', issues: [{ message: err.message }] }, 400)
      }
      throw err
    }
  })

  r.put('/hotkeys/status', hubShell, async (c) => {
    const body = HotkeysReport.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid_request', issues: body.error.issues }, 400)
    const before = (await store.hotkeyStatus()).bar
    const status = await store.setHotkeyStatus(body.data)
    // Only a changed report: the shell reports at every start.
    if (status.bar !== before) publishScene(bus, await store.scene(portals()), new Date(), true)
    return c.json({ status })
  })

  /**
   * The scene plus `cards`: per glance tile in the answer, whether its chosen view is a `card` a portal
   * that is on declares, so the shell opens a slot window there without reading manifests. Derived
   * on every read, never stored: a portal switched off, or a view it no longer declares, is false.
   * Its `kept` part adds, for the kept ids in the answer, each saved place and each size a manifest
   * declares (ADR-0046), so the shell reads no manifest for those either.
   */
  async function sceneWithCards() {
    const on = portals()
    const scene = await store.scene(on)
    const running = new Set(on)
    const cards = scene.slots.views.map(
      (v) =>
        running.has(v.portal) &&
        (views?.(v.portal)?.some((g) => g.id === v.view && g.shape === 'card') ?? false),
    )
    return { ...scene, kept: await keptWithPlaces(scene.kept.ids), cards }
  }

  async function keptWithPlaces(ids: string[]) {
    const sizes: Record<string, KeptSize> = {}
    for (const id of ids) {
      const size = keptSize?.(id)
      if (size !== undefined) sizes[id] = { width: size.width, height: size.height }
    }
    return { ids, places: await store.keptPlaces(ids), sizes }
  }

  function portalSizesOf(ids: readonly string[]): Record<string, PortalSizesAnswer> {
    const answer: Record<string, PortalSizesAnswer> = {}
    for (const id of ids) {
      const sizes = portalSizes?.(id)
      if (sizes === undefined) continue
      const { compact, wide, tile } = sizes
      answer[id] = {
        compact: compact.width,
        wide: { width: wide.width, height: wide.height },
        tile,
      }
    }
    return answer
  }

  r.put('/monitors', hubShell, async (c) => {
    const body = MonitorsReport.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid_request', issues: body.error.issues }, 400)
    return c.json({ monitors: await store.setMonitors(body.data) })
  })

  // ADR-0040: one portal Off, at a Glance or Full, changed in both lists in one transaction
  // (store.ts setDesktop), so the hub's table never writes a whole list and can't undo a keep made
  // from a body. Admin or `layout` (a paired screen), like the kept route; PATCH too (the hub's
  // client sends PATCH).
  r.on(['PUT', 'PATCH'], '/:widget/desktop', async (c) => {
    const widget = WidgetId.safeParse(c.req.param('widget'))
    const body = DesktopBody.safeParse(await c.req.json().catch(() => null))
    if (!widget.success || !body.success) {
      const issues = [...(widget.error?.issues ?? []), ...(body.error?.issues ?? [])]
      return c.json({ error: 'invalid_request', issues }, 400)
    }
    const glanceViews = (p: string) => (views?.(p) ?? []).map((v) => v.id)
    try {
      const { show, view } = body.data
      const desktop = await store.setDesktop(widget.data, show, view, portals(), glanceViews)
      publishScene(bus, await store.scene(portals()), new Date())
      return c.json({ desktop })
    } catch (err) {
      if (err instanceof DesktopError) {
        const status = err.code === 'unknown_portal' ? 404 : err.code.endsWith('_full') ? 409 : 400
        return c.json({ error: err.code, issues: [{ message: err.message }] }, status)
      }
      if (err instanceof LayoutError) {
        return c.json({ error: 'invalid_request', issues: [{ message: err.message }] }, 400)
      }
      throw err
    }
  })

  // #700: keep one portal's body open beside the console, or let it go. The hub and the shell's
  // `widget_keep` both come here; the store changes this one id in one transaction and holds the
  // cap, so neither undoes the other and a stale copy in the shell can't save a seventh. The list
  // is never written whole (it isn't a ScenePart), and a change never restarts core. Should the
  // publish fail after the write, the scene's watch publishes the saved list within a second.
  // PATCH too: the hub's client sends PATCH, not PUT (@silas/sdk/client).
  r.on(['PUT', 'PATCH'], '/:widget/kept', async (c) => {
    const widget = WidgetId.safeParse(c.req.param('widget'))
    const body = KeptBody.safeParse(await c.req.json().catch(() => null))
    if (!widget.success || !body.success) {
      const issues = [...(widget.error?.issues ?? []), ...(body.error?.issues ?? [])]
      return c.json({ error: 'invalid_request', issues }, 400)
    }
    try {
      await store.setKept(widget.data, body.data.kept, portals())
      const scene = await store.scene(portals())
      publishScene(bus, scene, new Date())
      return c.json({ kept: scene.kept })
    } catch (err) {
      if (err instanceof KeptError) {
        const issues = [{ message: err.message }]
        return c.json({ error: err.code, issues }, err.code === 'kept_full' ? 409 : 404)
      }
      if (err instanceof LayoutError) {
        return c.json({ error: 'invalid_request', issues: [{ message: err.message }] }, 400)
      }
      throw err
    }
  })

  // ADR-0046: where the owner locked a kept body, saved by the shell when the body's lock closes,
  // or forgotten (null) when it is put back. Only a kept portal has one, and letting the body go
  // forgets it (store.ts). Admin or `layout`, like the kept route; PATCH too. The place isn't in the
  // scene's event, so the event is published whether or not the scene changed: its readers read
  // GET /v1/layout again.
  r.on(['PUT', 'PATCH'], '/:widget/kept/place', async (c) => {
    const widget = WidgetId.safeParse(c.req.param('widget'))
    const body = PlaceBody.safeParse(await c.req.json().catch(() => null))
    if (!widget.success || !body.success) {
      const issues = [...(widget.error?.issues ?? []), ...(body.error?.issues ?? [])]
      return c.json({ error: 'invalid_request', issues }, 400)
    }
    try {
      const places = await store.setKeptPlace(widget.data, body.data.place, portals())
      publishScene(bus, await store.scene(portals()), new Date(), true)
      return c.json({ places })
    } catch (err) {
      if (err instanceof KeptError) {
        const issues = [{ message: err.message }]
        return c.json({ error: err.code, issues }, err.code === 'not_kept' ? 409 : 404)
      }
      if (err instanceof LayoutError) {
        return c.json({ error: 'invalid_request', issues: [{ message: err.message }] }, 400)
      }
      throw err
    }
  })

  r.on(['PUT', 'PATCH'], '/:widget/cluster', async (c) => {
    const widget = WidgetId.safeParse(c.req.param('widget'))
    const body = ClusterBody.safeParse(await c.req.json().catch(() => null))
    if (!widget.success || !body.success) {
      const issues = [...(widget.error?.issues ?? []), ...(body.error?.issues ?? [])]
      return c.json({ error: 'invalid_request', issues }, 400)
    }
    // Only a portal's: GET /v1/layout lists every saved id, and the map holds MAX_WIDGETS.
    if (!known(widget.data)) {
      const issues = [{ message: `Not a portal with a widget: ${widget.data}.` }]
      return c.json({ error: 'unknown_portal', issues }, 404)
    }
    try {
      return c.json({ cluster: await store.setCluster(widget.data, body.data.cluster) })
    } catch (err) {
      if (err instanceof LayoutError) {
        return c.json({ error: 'invalid_request', issues: [{ message: err.message }] }, 400)
      }
      throw err
    }
  })

  return r
}
