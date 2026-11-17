import { Hono } from 'hono'
import { z } from 'zod'
import { ADMIN } from '../../auth/scopes.ts'
import type { QuietSwitch } from '../../coach/quiet.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

const Body = z.strictObject({ on: z.boolean() })

/**
 * /v1/coach/quiet (admins only, #513): the quiet check's switch, off by default. With it on, a
 * portal used most days that goes quiet gets one question in the proposals inbox.
 */
export function coachRoutes(quiet: Pick<QuietSwitch, 'get' | 'set'>): Hono<{
  Variables: AuthVariables
}> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))
  r.get('/quiet', async (c) => c.json({ on: await quiet.get() }))
  r.patch('/quiet', async (c) => {
    let raw: unknown
    try {
      raw = await c.req.json()
    } catch {
      raw = undefined
    }
    const parsed = Body.safeParse(raw)
    if (!parsed.success) return c.json({ error: 'invalid_input', issues: parsed.error.issues }, 400)
    return c.json({ on: await quiet.set(parsed.data.on) })
  })
  return r
}
