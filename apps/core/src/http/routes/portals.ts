import { Hono } from 'hono'
import { ADMIN } from '../../auth/scopes.ts'
import type { PortalStatuses } from '../../plugins/status.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

/**
 * /v1/portals (admins only). GET /status: each running portal's state (#206), in the plugins'
 * order: `ready`, `needs-setup` with the one step to take, or `failing` with a cause, as the
 * hub's Portal masters card and Silas's prompt read it.
 */
export function portalRoutes(statuses: PortalStatuses): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))
  r.get('/status', async (c) => c.json({ portals: await statuses.list() }))
  return r
}
