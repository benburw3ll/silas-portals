import { Hono } from 'hono'
import { ADMIN } from '../../auth/scopes.ts'
import { MAX_AUDIT_ROWS, type CallAudit } from '../../plugins/audit.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

/**
 * GET /v1/audit?limit= (admins only, #157): the newest call audit rows first, 50 by default and
 * at most MAX_AUDIT_ROWS. Metadata only: caller, action, outcome, duration and cause.
 */
export function auditRoutes(audit: CallAudit): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))

  r.get('/', async (c) => {
    const raw = c.req.query('limit') ?? '50'
    const limit = Number(raw)
    if (!/^\d+$/.test(raw) || limit < 1 || limit > MAX_AUDIT_ROWS) {
      return c.json(
        {
          error: 'invalid_limit',
          message: `limit is a whole number from 1 to ${String(MAX_AUDIT_ROWS)}`,
        },
        400,
      )
    }
    return c.json({ rows: await audit.newest(limit) })
  })

  return r
}
