import { Hono } from 'hono'
import { CATALOG } from '../../auth/scopes.ts'
import type { CatalogService } from '../../catalog/service.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

/**
 * GET /v1/catalog (#291): what every portal declares, on or off, and the automation kinds the
 * engine accepts. For `admin` (which `hasScope` always lets through) and the read-only `catalog`
 * scope, which no other route asks for.
 */
export function catalogRoutes(catalog: CatalogService): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(CATALOG))
  r.get('/', async (c) => c.json(await catalog.catalog()))
  return r
}
