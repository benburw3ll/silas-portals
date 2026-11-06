import { Hono } from 'hono'
import type { Budget } from '../../ai/budget.ts'
import { CapsError, type CapsStore } from '../../ai/caps.ts'
import { ADMIN } from '../../auth/scopes.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

/**
 * /v1/ai (admin only): AI spend against the caps, from the ledger the caps count, and the home's
 * caps. PATCH /caps changes some of them; the next AI call uses them. Only the owner holds the
 * admin scope, so no plugin, widget or assistant token can raise a cap here.
 */
export function aiRoutes(budget: Budget, caps: CapsStore): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))

  r.get('/usage', async (c) => c.json(await budget.status()))

  r.get('/caps', async (c) => c.json(await caps.get()))

  r.patch('/caps', async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'invalid_json' }, 400)
    }
    try {
      // Read through the budget before and after, so the change is logged with both values.
      await budget.caps()
      const { after } = await caps.update(body)
      await budget.caps()
      return c.json(after)
    } catch (err) {
      if (err instanceof CapsError)
        return c.json({ error: 'invalid_caps', message: err.message }, 400)
      throw err
    }
  })

  return r
}
