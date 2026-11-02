import { Hono } from 'hono'
import { z } from 'zod'
import { ADMIN, Scope } from '../../auth/scopes.ts'
import type { TokenRegistry } from '../../auth/tokens.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

const CreateToken = z.object({
  name: z.string().trim().min(1).max(64),
  scopes: z.array(Scope).min(1).max(32),
})

/** /v1/auth: who am I, and (admin only) create, list and revoke tokens. */
export function authRoutes(registry: TokenRegistry): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()

  r.get('/whoami', (c) => {
    const { id, name, scopes, ephemeral } = c.get('auth')
    return c.json({ id, name, scopes, ephemeral })
  })

  r.use('/tokens', requireScope(ADMIN))
  r.use('/tokens/*', requireScope(ADMIN))

  r.get('/tokens', (c) => c.json({ tokens: registry.list() }))

  r.post('/tokens', async (c) => {
    const parsed = CreateToken.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success)
      return c.json({ error: 'invalid_request', issues: parsed.error.issues }, 400)
    // The token appears in this one response and nowhere else.
    return c.json(await registry.create(parsed.data.name, parsed.data.scopes), 201)
  })

  r.delete('/tokens/:id', async (c) =>
    (await registry.revoke(c.req.param('id')))
      ? c.body(null, 204)
      : c.json({ error: 'not_found' }, 404),
  )

  return r
}
