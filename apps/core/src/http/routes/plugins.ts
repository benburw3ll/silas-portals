import { sceneOf, type PluginDef } from '@silas/sdk'
import { Hono } from 'hono'
import { z } from 'zod'
import { ADMIN, hasScope, pluginScope, SCENE } from '../../auth/scopes.ts'
import { standInViews, type StandIn } from '../../plugins/stand-ins.ts'
import { PortalSwitchError, type PortalState, type PortalSwitches } from '../../plugins/switches.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

const Switch = z.strictObject({ on: z.boolean() })

/**
 * /v1/plugins: the loaded plugins this token may use, and whether each has a widget window.
 * The shell opens one widget window per plugin with `widget: true`. A plugin that depends on
 * something unofficial also has its `experimental` sentence. Each carries its `scene`: the orb's
 * glyph and its glance views (#388); a `scene` token sees every portal's entry (ADR-0030).
 *
 * Synthetic stand-ins (#395, dev homes only) follow, listed with the example's widget; they have
 * no switch, so /switches never lists them.
 *
 * /v1/plugins/switches (admins only, #201): every compiled-in portal with its switch for this
 * home, whether this core runs it, and whether core is about to restart to apply a change. PATCH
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
  const view = (s: PortalState) => ({
    id: s.id,
    name: s.name,
    description: s.description,
    devOnly: s.devOnly,
    ...(s.experimental === null ? {} : { experimental: s.experimental }),
    widget: widgets.has(s.id),
    on: s.on,
    running: running.has(s.id),
  })

  r.get('/', (c) => {
    const { scopes } = c.get('auth')
    return c.json({
      plugins: [
        ...plugins
          .filter(
            ({ manifest }) => hasScope(scopes, pluginScope(manifest.id)) || hasScope(scopes, SCENE),
          )
          .map(({ manifest: { id, name, version, description, experimental, scene } }) => ({
            id,
            name,
            version,
            description,
            widget: widgets.has(id),
            scene: sceneOf(scene, widgets.has(id)),
            ...(experimental === undefined ? {} : { experimental }),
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
