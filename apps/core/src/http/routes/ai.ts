import { Hono } from 'hono'
import type { Budget } from '../../ai/budget.ts'
import { ADMIN } from '../../auth/scopes.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

/** /v1/ai (admin only): AI spend against the caps, from the ledger the caps count. */
export function aiRoutes(budget: Budget): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))

  r.get('/usage', async (c) => c.json(await budget.status()))

  return r
}
