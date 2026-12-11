import { Hono, type Context } from 'hono'
import { ADMIN, hasScope, pluginScope, SCENE } from '../../auth/scopes.ts'
import type { GlanceService } from '../../plugins/glance.ts'
import type { PortalStatuses } from '../../plugins/status.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

type Ctx = Context<{ Variables: AuthVariables }>

/**
 * /v1/portals. GET /status (admins only): each running portal's state (#206), in the plugins'
 * order: `ready`, `needs-setup` with the one step to take, or `failing` with a cause, as the
 * hub's Portal masters card and Silas's prompt read it.
 *
 * The glance views (#388, ADR-0030), for the portal's own widget (`plugin:<id>`), the scene page
 * (`scene`) and admins; any other token gets 403. GET /<id>/glance: its glyph and views;
 * GET /<id>/glance/<view>: the view's payload with the portal's state and time (its `class` is
 * always null for now);
 * GET /<id>/glance/<view>/still: the image a `still` view shows now.
 */
export function portalRoutes(
  statuses: PortalStatuses,
  glance: GlanceService,
): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()

  // Registered before the admin gate, which would refuse them; each checks its own scope first.
  const forbidden = (c: Ctx): Response | null => {
    const { scopes } = c.get('auth')
    const scope = pluginScope(c.req.param('id') ?? '')
    if (hasScope(scopes, scope) || hasScope(scopes, SCENE)) return null
    return c.json({ error: 'forbidden', scope }, 403)
  }
  const notFound = (c: Ctx) => c.json({ error: 'not_found' }, 404)

  r.get('/:id/glance', (c) => {
    const refused = forbidden(c)
    if (refused !== null) return refused
    const id = c.req.param('id')
    const views = glance.views(id)
    return views === null ? notFound(c) : c.json({ portal: id, ...views })
  })

  r.get('/:id/glance/:view', async (c) => {
    const refused = forbidden(c)
    if (refused !== null) return refused
    const answer = await glance.view(c.req.param('id'), c.req.param('view'))
    return answer === null ? notFound(c) : c.json(answer)
  })

  r.get('/:id/glance/:view/still', async (c) => {
    const refused = forbidden(c)
    if (refused !== null) return refused
    const still = await glance.still(c.req.param('id'), c.req.param('view'))
    if (still === null) return notFound(c)
    return c.body(new Uint8Array(still.data), 200, {
      'content-type': still.type,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
  })

  r.use(requireScope(ADMIN))
  r.get('/status', async (c) => c.json({ portals: await statuses.list() }))
  return r
}
