import type { GlanceView } from '@silas/sdk'
import { Hono } from 'hono'
import { z } from 'zod'
import { ADMIN, hasScope, pluginScope, SCENE } from '../../auth/scopes.ts'
import type { EventBus } from '../../events/bus.ts'
import { publishScene } from '../../layout/scene.ts'
import {
  Cluster,
  CompactValue,
  DEFAULT_CLUSTERS,
  Dock,
  HotkeysReport,
  MAX_WIDGETS,
  MonitorsReport,
  ScenePart,
  Size,
  WidgetId,
} from '../../layout/settings.ts'
import {
  KeptError,
  LayoutError,
  Position,
  setScenePart,
  type LayoutStore,
} from '../../layout/store.ts'
import { NoMonitorsError } from '../../layout/tidy.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

const Lock = z.strictObject({ locked: z.boolean() })
const KeptBody = z.strictObject({ kept: z.boolean() })
const ClusterBody = z.strictObject({ cluster: Cluster })
const CompactDefaultBody = z.strictObject({ default: CompactValue })
/** null clears the widget's override, so it follows the default again. */
const CompactBody = z.strictObject({ compact: CompactValue.nullable() })
const TidyBody = z.strictObject({ widgets: z.array(WidgetId).max(MAX_WIDGETS).optional() })

/**
 * /v1/layout (admin only: the shell and the hub): where each widget sits, whether it's locked,
 * the dock and each widget's cluster, and what the shell reports about monitors and sizes.
 * Widgets ask the shell, which checks and saves (apps/desktop windows.rs); their one call here
 * is GET /<widget>/compact, for their own setting only. The scene window's (ADR-0030) is GET
 * /scene, under its own `scene` scope.
 * Nothing here moves a window: the shell moves them on the owner's command (its tray's Tidy).
 */
export function layoutRoutes(
  store: LayoutStore,
  {
    bus,
    portals,
    views,
  }: {
    bus: EventBus
    portals: () => readonly string[]
    /** A running portal's glance views (GlanceService.views), so the answer names card slots. */
    views?: (portal: string) => readonly GlanceView[] | undefined
  },
): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()

  // The one read a widget makes here (#295): its own compact setting, so a change in the hub
  // applies on its next hover. Registered before the admin gate, which would refuse it; it
  // answers only for the token's own plugin (or admin). Every write below stays admin only.
  r.get('/:widget/compact', async (c) => {
    const widget = WidgetId.safeParse(c.req.param('widget'))
    if (!widget.success) {
      return c.json({ error: 'invalid_request', issues: widget.error.issues }, 400)
    }
    const scope = pluginScope(widget.data)
    if (!hasScope(c.get('auth').scopes, scope)) return c.json({ error: 'forbidden', scope }, 403)
    const compact = await store.compact()
    return c.json({
      setting: Object.hasOwn(compact.widgets, widget.data)
        ? (compact.widgets[widget.data] ?? null)
        : null,
      default: compact.default,
    })
  })

  // The scene window's one read (#387, ADR-0030): its own scope or admin, before the admin gate.
  r.get('/scene', requireScope(SCENE), async (c) => c.json({ scene: await store.scene(portals()) }))

  r.use(requireScope(ADMIN))

  // Every scene write is admin only, and each publishes the retained core.sceneChanged; a new
  // mode also makes a running core restart (layout/scene.ts). Before /:widget/..., so "scene" is
  // never read as a widget id.
  r.patch('/scene/:part', async (c) => {
    const part = ScenePart.safeParse(c.req.param('part'))
    if (!part.success) return c.json({ error: 'not_found' }, 404)
    const body: unknown = await c.req.json().catch(() => null)
    try {
      const saved = await setScenePart(store, part.data, body)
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
      widgets: await store.list(),
      dock: await store.dock(),
      monitors: await store.monitors(),
      // For a widget with nothing saved yet: its cluster is this, else body.
      defaultClusters: DEFAULT_CLUSTERS,
      // #295: the default and each widget's override; a widget missing from `widgets` follows it.
      compact: await store.compact(),
      // #387: the desktop scene, as GET /scene answers it, with which slots hold a card (ADR-0032).
      scene: await sceneWithCards(),
      // #504: the command bar's keys, and whether the shell could register each hotkey.
      hotkeys: await store.hotkeys(),
      hotkeyStatus: await store.hotkeyStatus(),
    }),
  )

  // #504: the owner's keys for the command bar (the hub), and the shell's report of each hotkey.
  r.patch('/hotkeys', async (c) => {
    try {
      return c.json({ hotkeys: await store.setHotkeys(await c.req.json().catch(() => null)) })
    } catch (err) {
      if (err instanceof LayoutError) {
        return c.json({ error: 'invalid_request', issues: [{ message: err.message }] }, 400)
      }
      throw err
    }
  })

  r.put('/hotkeys/status', async (c) => {
    const body = HotkeysReport.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid_request', issues: body.error.issues }, 400)
    return c.json({ status: await store.setHotkeyStatus(body.data) })
  })

  /**
   * The scene plus `cards`: per slot on the rail, whether its chosen view is a `card` a portal
   * that is on declares, so the shell opens a slot window there without reading manifests. Derived
   * on every read, never stored: a portal switched off, or a view it no longer declares, is false.
   */
  async function sceneWithCards() {
    const on = portals()
    const scene = await store.scene(on)
    const running = new Set(on)
    const cards = scene.slots.views
      .slice(0, scene.slots.count)
      .map(
        (v) =>
          v !== null &&
          running.has(v.portal) &&
          (views?.(v.portal)?.some((g) => g.id === v.view && g.shape === 'card') ?? false),
      )
    return { ...scene, cards }
  }

  r.on(['PUT', 'PATCH'], '/compact', async (c) => {
    const body = CompactDefaultBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid_request', issues: body.error.issues }, 400)
    return c.json({ compact: await store.setCompactDefault(body.data.default) })
  })

  // PATCH too: the hub's client sends PATCH, not PUT (@silas/sdk/client).
  r.on(['PUT', 'PATCH'], '/dock', async (c) => {
    const body = Dock.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid_request', issues: body.error.issues }, 400)
    return c.json({ dock: await store.setDock(body.data) })
  })

  r.put('/monitors', async (c) => {
    const body = MonitorsReport.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid_request', issues: body.error.issues }, 400)
    return c.json({ monitors: await store.setMonitors(body.data) })
  })

  r.post('/tidy', async (c) => {
    // No body tidies every widget with a size; a body that isn't JSON is refused, as elsewhere.
    const text = await c.req.text()
    let json: unknown = {}
    try {
      if (text.trim() !== '') json = JSON.parse(text)
    } catch {
      json = null
    }
    const body = TidyBody.safeParse(json)
    if (!body.success) return c.json({ error: 'invalid_request', issues: body.error.issues }, 400)
    try {
      return c.json(await store.tidy(body.data.widgets))
    } catch (err) {
      if (err instanceof NoMonitorsError) return c.json({ error: 'no_monitors' }, 409)
      throw err
    }
  })

  r.put('/:widget/position', async (c) => {
    const widget = WidgetId.safeParse(c.req.param('widget'))
    const body = Position.safeParse(await c.req.json().catch(() => null))
    if (!widget.success || !body.success) {
      return c.json({ error: 'invalid_request', issues: body.error?.issues ?? [] }, 400)
    }
    return c.json({ position: await store.savePosition(widget.data, body.data) })
  })

  r.put('/:widget/lock', async (c) => {
    const widget = WidgetId.safeParse(c.req.param('widget'))
    const body = Lock.safeParse(await c.req.json().catch(() => null))
    if (!widget.success || !body.success) {
      return c.json({ error: 'invalid_request', issues: body.error?.issues ?? [] }, 400)
    }
    await store.setLocked(widget.data, body.data.locked)
    return c.json({ locked: body.data.locked })
  })

  // #700: keep one portal's body open beside the console, or let it go. The hub and the shell's
  // `widget_keep` both come here; the store changes this one id in one transaction and holds the
  // cap, so neither undoes the other and a stale copy in the shell can't save a fifth. The list
  // is never written whole (it isn't a ScenePart), and a change never restarts core: only the
  // mode does (layout/scene.ts). Should the publish fail after the write, the scene's watch
  // publishes the saved list within a second.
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

  r.put('/:widget/size', async (c) => {
    const widget = WidgetId.safeParse(c.req.param('widget'))
    const body = Size.safeParse(await c.req.json().catch(() => null))
    if (!widget.success || !body.success) {
      return c.json({ error: 'invalid_request', issues: body.error?.issues ?? [] }, 400)
    }
    try {
      return c.json({ size: await store.setSize(widget.data, body.data) })
    } catch (err) {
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
      return c.json({ error: 'invalid_request', issues: body.error?.issues ?? [] }, 400)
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

  r.on(['PUT', 'PATCH'], '/:widget/compact', async (c) => {
    const widget = WidgetId.safeParse(c.req.param('widget'))
    const body = CompactBody.safeParse(await c.req.json().catch(() => null))
    if (!widget.success || !body.success) {
      const issues = [...(widget.error?.issues ?? []), ...(body.error?.issues ?? [])]
      return c.json({ error: 'invalid_request', issues }, 400)
    }
    try {
      return c.json({ compact: await store.setCompact(widget.data, body.data.compact) })
    } catch (err) {
      if (err instanceof LayoutError) {
        return c.json({ error: 'invalid_request', issues: [{ message: err.message }] }, 400)
      }
      throw err
    }
  })

  return r
}
