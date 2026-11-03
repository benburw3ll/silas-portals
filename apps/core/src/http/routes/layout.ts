import { Hono } from 'hono'
import { z } from 'zod'
import { ADMIN } from '../../auth/scopes.ts'
import { Position, WidgetId, type LayoutStore } from '../../layout/store.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

const Lock = z.strictObject({ locked: z.boolean() })

/**
 * /v1/layout (admin only: the shell): where each widget sits and whether it's locked. Widgets
 * never call these; they ask the shell, which checks and saves (apps/desktop windows.rs).
 */
export function layoutRoutes(store: LayoutStore): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))

  r.get('/', async (c) => c.json({ widgets: await store.list() }))

  r.put('/:widget/position', async (c) => {
    const widget = WidgetId.safeParse(c.req.param('widget'))
    const body = Position.safeParse(await c.req.json().catch(() => null))
    if (!widget.success || !body.success) {
      return c.json({ error: 'invalid_request', issues: body.error?.issues ?? [] }, 400)
    }
    return c.json({ position: await store.savePosition(widget.data, body.data) })
  })

  r.put('/:widget/lock', async (c) => {
    const widget = WidgetId.safeParse(c.req.param('widget'))
    const body = Lock.safeParse(await c.req.json().catch(() => null))
    if (!widget.success || !body.success) {
      return c.json({ error: 'invalid_request', issues: body.error?.issues ?? [] }, 400)
    }
    await store.setLocked(widget.data, body.data.locked)
    return c.json({ locked: body.data.locked })
  })

  return r
}
