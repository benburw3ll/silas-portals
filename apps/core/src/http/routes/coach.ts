import { Hono } from 'hono'
import { z } from 'zod'
import { ADMIN } from '../../auth/scopes.ts'
import type { WeeklyBrief } from '../../coach/brief.ts'
import type { QuietSwitch } from '../../coach/quiet.ts'
import type { Notices } from '../../notices/service.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

const Body = z.strictObject({ on: z.boolean() })
const Answer = z.strictObject({ answer: z.literal('not-useful').nullable() })

/** What Silas noticed (ADR-0095), and the owner's answer to one. */
export interface NoticedRoutes {
  notices: Pick<Notices, 'list'>
  /** The report's, since Not useful declines a fix that still waits. */
  report: Pick<WeeklyBrief, 'answer'>
}

/**
 * /v1/coach/quiet (admins only, #513): the quiet check's switch, off by default. With it on, a
 * portal used most days that goes quiet gets one question in the proposals inbox.
 *
 * GET /v1/coach/notices (#1482) is what Silas noticed and still holds, each with its evidence and
 * the owner's answer, and the kinds that rest; POST /v1/coach/notices/:id saves an answer, Not
 * useful or null to take it back.
 */
export function coachRoutes(
  quiet: Pick<QuietSwitch, 'get' | 'set'>,
  noticed?: NoticedRoutes,
): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))
  if (noticed !== undefined) {
    r.get('/notices', async (c) => c.json(await noticed.notices.list()))
    r.post('/notices/:id{[0-9]{1,9}}', async (c) => {
      const body = Answer.safeParse(await c.req.json().catch(() => undefined))
      if (!body.success) return c.json({ error: 'invalid_input', issues: body.error.issues }, 400)
      const id = Number(c.req.param('id'))
      if (!(await noticed.report.answer(id, body.data.answer, 'hub'))) {
        return c.json({ error: 'unknown_notice' }, 404)
      }
      return c.json(await noticed.notices.list())
    })
  }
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
