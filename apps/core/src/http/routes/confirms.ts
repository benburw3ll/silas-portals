import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { ADMIN } from '../../auth/scopes.ts'
import { ConfirmPressError, type ConfirmService } from '../../confirm/service.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

const Press = z.strictObject({ button: z.string().regex(/^[a-z]{1,16}$/) })

const STATUS = {
  unknown_confirm: 404,
  expired: 409,
  not_pending: 409,
  unknown_button: 400,
} as const
/** A button the question doesn't have reads as a bad body. */
const CODE = { unknown_button: 'invalid_input' } as const

/** How long a hub press may run: a rule change is one settings write. */
const PRESS_MS = 30_000

/**
 * /v1/confirms (admins only, #290): the questions waiting for the owner's OK that the hub may
 * answer (a rule's edit or removal, calls held for outside text #1333), and a press of one of
 * their buttons. Only kinds registered for the hub are listed or pressed: never an old command's
 * or an old message's held calls. A press claims the question once, within its time, as
 * Telegram's does.
 */
export function confirmRoutes(confirms: ConfirmService): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))

  r.get('/', async (c) => c.json({ pending: await confirms.pendingForHub() }))

  r.post('/:id/press', async (c: Context) => {
    const id = Number(c.req.param('id'))
    if (!Number.isSafeInteger(id) || id <= 0) return c.json({ error: 'unknown_confirm' }, 404)
    let raw: unknown
    try {
      raw = await c.req.json()
    } catch {
      raw = undefined
    }
    const parsed = Press.safeParse(raw)
    if (!parsed.success) return c.json({ error: 'invalid_input', issues: parsed.error.issues }, 400)
    try {
      const result = await confirms.pressFromHub(
        id,
        parsed.data.button,
        AbortSignal.timeout(PRESS_MS),
      )
      return c.json({ result })
    } catch (err) {
      if (!(err instanceof ConfirmPressError)) throw err
      const error = err.code === 'unknown_button' ? CODE.unknown_button : err.code
      return c.json({ error }, STATUS[err.code])
    }
  })

  return r
}
