import { Hono } from 'hono'
import { ADMIN } from '../../auth/scopes.ts'
import type { Scheduler } from '../../jobs/scheduler.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

/** /v1/jobs (admin only): scheduled jobs with their last and next runs, and running one now. */
export function jobRoutes(scheduler: Scheduler): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))

  r.get('/', async (c) => c.json({ jobs: await scheduler.list() }))

  r.post('/:name/run', (c) => {
    switch (scheduler.runNow(c.req.param('name'))) {
      case 'started':
        return c.json({ started: true }, 202)
      case 'running':
        return c.json({ error: 'already_running' }, 409)
      case 'unknown':
        return c.json({ error: 'not_found' }, 404)
    }
  })

  return r
}
