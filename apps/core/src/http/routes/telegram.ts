import { Hono } from 'hono'
import { ADMIN } from '../../auth/scopes.ts'
import type { TelegramService } from '../../telegram/service.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

/**
 * GET /v1/telegram (admins only): whether core runs the bot, which bot, whether it is polling and
 * why not, and when the last update came. Never the token or the chat. Turning it on or off is
 * `cli telegram enable|disable`, kept out of the API for the cutover's sake (ADR-0011).
 */
export function telegramRoutes(telegram: TelegramService): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))
  r.get('/', async (c) => c.json(await telegram.view()))
  return r
}
