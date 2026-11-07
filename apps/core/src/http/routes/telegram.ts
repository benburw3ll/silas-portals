import { Hono } from 'hono'
import { ADMIN } from '../../auth/scopes.ts'
import { PairingRefused, type TelegramService } from '../../telegram/service.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

/**
 * /v1/telegram (admins only). GET: whether core runs the bot, which bot, whether it is polling
 * and why not, and when the last update came. Never the token or the chat. Turning it on or off
 * is `cli telegram enable|disable`, kept out of the API for the cutover's sake (ADR-0011).
 * POST /pair: a one-time code for the private /start that captures the chat (#297), in this
 * answer only; 409 once a chat is set.
 */
export function telegramRoutes(telegram: TelegramService): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))
  r.get('/', async (c) => c.json(await telegram.view()))
  r.post('/pair', async (c) => {
    try {
      return c.json(await telegram.pair(), 201)
    } catch (err) {
      if (err instanceof PairingRefused) return c.json({ error: err.code }, 409)
      throw err
    }
  })
  return r
}
