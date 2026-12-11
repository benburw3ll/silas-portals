import { sceneOf, type PluginDef } from '@silas/sdk'
import { Hono } from 'hono'
import { z } from 'zod'
import { ADMIN, hasScope, pluginScope, SCENE } from '../../auth/scopes.ts'
import { standInViews, type StandIn } from '../../plugins/stand-ins.ts'
import { PortalSwitchError, type PortalState, type PortalSwitches } from '../../plugins/switches.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

const Switch = z.strictObject({ on: z.boolean() })

/**
 * /v1/plugins: the loaded plugins this token may use, and whether each has a widget (its body).
 * The console lists the ones with `widget: true`, and the shell opens a body only for one of
 * them, when the owner asks (apps/desktop's scene.rs). A plugin that depends on
 * something unofficial also has its `experimental` sentence. Each carries its `scene`: the orb's
 * glyph and its glance views (#388); a `scene` token sees every portal's entry (ADR-0030). A
 * portal under another as a tab carries that portal's id as `tabOf` (ADR-0068 decision 7), here
 * and on /switches, so the console's rail and the hub's Portals page put it under that portal.
 *
 * Synthetic stand-ins (#395, dev homes only) follow, listed with the example's widget; they have
 * no switch, so /switches never lists them.
 *
 * A `scene` token also gets `off` (#617): the compiled-in portals with a widget that are switched
 * off, each with its id, name and glyph alone. The console reads them as off and keeps them off
 * its rail (apps/ui/src/scene/data.ts). devOnly ones are listed only on a dev core.
 *
 * /v1/plugins/switches (admins only, #201): every compiled-in portal with its switch for this
 * home, whether this core runs it, its orb's glyph (the hub's tiles, #614), and whether core is
 * about to restart to apply a change. PATCH
 * /switches/<id> { on } switches one; core restarts by itself a few seconds later.
 */
export function pluginRoutes(
  plugins: readonly PluginDef[],
  widgets: ReadonlySet<string>,
  switches: PortalSwitches,
  standIns: readonly StandIn[] = [],
): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  const running = new Set(plugins.map((p) => p.manifest.id))
  /** The portal it sits under as a tab (ADR-0068 decision 7), when its manifest says so. */
  const tab = (tabOf: string | undefined) => (tabOf === undefined ? {} : { tabOf })
  const view = (s: PortalState) => {
    const { manifest } = switches.portal(s.id)
    return {
      id: s.id,
      name: s.name,
      description: s.description,
      devOnly: s.devOnly,
      ...(s.experimental === null ? {} : { experimental: s.experimental }),
      widget: widgets.has(s.id),
      glyph: sceneOf(manifest.scene, false).glyph,
      ...tab(manifest.tabOf),
      on: s.on,
      running: running.has(s.id),
    }
  }

  r.get('/', async (c) => {
    const { scopes } = c.get('auth')
    // The off portals (#617): for the scene's own token alone (an admin reads /switches), and
    // only id, name and glyph. A switch read that fails (a busy database) costs the console its
    // off list, never the portals that are on.
    const off = scopes.includes(SCENE)
      ? (await switches.off().catch(() => []))
          .filter(({ manifest: { id } }) => widgets.has(id) && !running.has(id))
          .map(({ manifest: { id, name, scene } }) => ({
            id,
            name,
            glyph: sceneOf(scene, false).glyph,
          }))
      : null
    return c.json({
      ...(off === null ? {} : { off }),
      plugins: [
        ...plugins
          .filter(
            ({ manifest }) => hasScope(scopes, pluginScope(manifest.id)) || hasScope(scopes, SCENE),
          )
          .map(({ manifest: { id, name, version, description, experimental, scene, tabOf } }) => ({
            id,
            name,
            version,
            description,
            widget: widgets.has(id),
            scene: sceneOf(scene, widgets.has(id)),
            ...(experimental === undefined ? {} : { experimental }),
            ...tab(tabOf),
          })),
        ...standIns
          .filter(({ id }) => hasScope(scopes, pluginScope(id)) || hasScope(scopes, SCENE))
          .map((s) => ({
            id: s.id,
            name: s.name,
            version: '0.0.0',
            description: s.description,
            widget: true,
            scene: standInViews(s),
          })),
      ],
    })
  })

  r.use('/switches', requireScope(ADMIN))
  r.use('/switches/*', requireScope(ADMIN))

  r.get('/switches', async (c) => {
    const list = (await switches.list()).map(view)
    return c.json({ plugins: list, restarting: list.some((p) => p.on !== p.running) })
  })

  r.patch('/switches/:id', async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'invalid_json' }, 400)
    }
    const parsed = Switch.safeParse(body)
    if (!parsed.success) return c.json({ error: 'invalid_input', issues: parsed.error.issues }, 400)
    try {
      await switches.set(c.req.param('id'), parsed.data.on)
    } catch (err) {
      if (!(err instanceof PortalSwitchError)) throw err
      if (err.code === 'unknown')
        return c.json({ error: 'unknown_plugin', message: err.message }, 404)
      const error = err.code === 'core' ? 'core_plugin' : 'migrations'
      return c.json({ error, message: err.message }, 409)
    }
    const list = (await switches.list()).map(view)
    return c.json({ plugins: list, restarting: list.some((p) => p.on !== p.running) })
  })

  return r
}
