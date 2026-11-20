import { Hono } from 'hono'
import { z } from 'zod'
import { DeliveryError, QUIET_MODES } from '../../alerts/delivery.ts'
import type { AlertService } from '../../alerts/service.ts'
import { AlertSettingError } from '../../alerts/settings.ts'
import { ADMIN } from '../../auth/scopes.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

const Patch = z.strictObject({
  on: z.boolean().optional(),
  options: z.record(z.string(), z.union([z.number(), z.boolean()])).optional(),
  quiet: z.enum(QUIET_MODES).optional(),
  removed: z.boolean().optional(),
})

/**
 * /v1/alerts (admins only, ADR-0015): every alert with its switch, options and their JSON Schema,
 * what it does in quiet hours, whether it's removed, whether core's Telegram can send, and the
 * delivery settings (#209). PATCH / changes the quiet hours, the ceiling per hour or the expiry;
 * PATCH /<name> switches one alert, changes some of its options or its quiet-hours mode, or
 * removes it from the hub's Alerts page or restores it (#937; core's own can't be removed).
 * Changes apply at once.
 */
export function alertRoutes(alerts: AlertService): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))

  r.get('/', async (c) => c.json(await alerts.view()))

  r.patch('/', async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'invalid_json' }, 400)
    }
    try {
      return c.json(await alerts.updateDelivery(body))
    } catch (err) {
      if (err instanceof DeliveryError) {
        return c.json({ error: 'invalid_input', message: err.message }, 400)
      }
      throw err
    }
  })

  r.patch('/:name', async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'invalid_json' }, 400)
    }
    const patch = Patch.safeParse(body)
    if (!patch.success) return c.json({ error: 'invalid_input', issues: patch.error.issues }, 400)
    try {
      const view = await alerts.update(c.req.param('name'), {
        ...(patch.data.on === undefined ? {} : { on: patch.data.on }),
        ...(patch.data.options === undefined ? {} : { options: patch.data.options }),
        ...(patch.data.quiet === undefined ? {} : { quiet: patch.data.quiet }),
        ...(patch.data.removed === undefined ? {} : { removed: patch.data.removed }),
      })
      return view === null ? c.json({ error: 'unknown_alert' }, 404) : c.json(view)
    } catch (err) {
      if (err instanceof AlertSettingError) {
        return c.json({ error: 'invalid_option', message: err.message }, 400)
      }
      throw err
    }
  })

  return r
}
