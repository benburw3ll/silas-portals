import { Hono } from 'hono'
import { ADMIN } from '../../auth/scopes.ts'
import { MAX_DAYS, type DailySummary } from '../../daily/summary.ts'
import { addDays, isDayKey } from '../../time.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

/**
 * GET /v1/daily?from&to (admins only, #108): the daily summary, newest day first, from `from` to
 * `to` (YYYY-MM-DD; by default the last 7 days, today included). Today is computed live, a past
 * day is its stored row, and a day never built has no lines and `builtAt: null`. Every line
 * shows, whatever its class: only AI context leaves classes out (#112).
 */
export function dailyRoutes(daily: DailySummary): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))

  r.get('/', async (c) => {
    const today = daily.todayKey()
    const from = c.req.query('from') ?? addDays(today, -6)
    const to = c.req.query('to') ?? today
    if (!isDayKey(from) || !isDayKey(to) || from > to || addDays(from, MAX_DAYS) <= to) {
      return c.json(
        {
          error: 'invalid_range',
          message: `from and to are days (YYYY-MM-DD), from first, at most ${String(MAX_DAYS)} days apart`,
        },
        400,
      )
    }
    const names = daily.names()
    const days = (await daily.range(from, to)).map((row) => ({
      day: row.day,
      live: row.day === today,
      builtAt: row.builtAt,
      lines: Object.entries(row.lines).map(([id, l]) => ({
        id,
        name: names.get(id) ?? id,
        line: l.line,
        class: l.class,
      })),
    }))
    return c.json({ today, days })
  })

  return r
}
