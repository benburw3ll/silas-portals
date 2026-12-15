import { Hono } from 'hono'
import type { Assistant } from '../../assistant/assistant.ts'
import { SettingsPatch } from '../../assistant/settings.ts'
import { ADMIN } from '../../auth/scopes.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

/**
 * /v1/assistant (admins only): the assistant's settings, its built-in rules, its tools by area,
 * and the system prompt and tool definitions exactly as Claude gets them. PATCH changes the
 * settings: limits and model field by field, rules and tools whole.
 */
export function assistantRoutes(assistant: Assistant): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))

  r.get('/', async (c) => {
    await assistant.store.refresh()
    return c.json(await assistant.view())
  })

  r.patch('/', async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'invalid_json' }, 400)
    }
    const patch = SettingsPatch.safeParse(body)
    if (!patch.success) return c.json({ error: 'invalid_input', issues: patch.error.issues }, 400)
    await assistant.store.update(patch.data)
    return c.json(await assistant.view())
  })

  return r
}
