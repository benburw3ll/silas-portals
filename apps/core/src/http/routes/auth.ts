import { Hono } from 'hono'
import { z } from 'zod'
import { ADMIN, Scope } from '../../auth/scopes.ts'
import type { TokenRegistry } from '../../auth/tokens.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

const CreateToken = z.object({
  name: z.string().trim().min(1).max(64),
  scopes: z.array(Scope).min(1).max(32),
  /** Kept in memory only, so it ends with this core process: the shell's window tokens. */
  ephemeral: z.boolean().default(false),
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
    const { name, scopes, ephemeral } = parsed.data
    const created = ephemeral
      ? registry.createEphemeral(name, scopes)
      : await registry.create(name, scopes)
    return c.json(created, 201)
  })

  r.delete('/tokens/:id', async (c) =>
    (await registry.revoke(c.req.param('id')))
      ? c.body(null, 204)
      : c.json({ error: 'not_found' }, 404),
  )

  return r
}
