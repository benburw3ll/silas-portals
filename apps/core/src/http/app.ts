import { Hono } from 'hono'
import type { Logger } from '../log.ts'
import { API_VERSION, APP_VERSION } from '../version.ts'
import { hostOriginGuard } from './middleware/host-origin.ts'

export interface AppDeps {
  log: Logger
  allowedOrigins: readonly string[]
  /** The bound port (0 until listening). */
  port: () => number
  startedAt: number
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono()

  app.use(async (c, next) => {
    const t0 = performance.now()
    await next()
    // Path only: query strings can carry user data.
    deps.log.debug(
      {
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        ms: Math.round(performance.now() - t0),
      },
      'request',
    )
  })
  app.use(hostOriginGuard({ port: deps.port, allowedOrigins: deps.allowedOrigins }))

  app.get('/v1/health', (c) =>
    c.json({
      ok: true,
      version: APP_VERSION,
      apiVersion: API_VERSION,
      uptimeMs: Date.now() - deps.startedAt,
    }),
  )

  app.notFound((c) => c.json({ error: 'not_found' }, 404))
  app.onError((err, c) => {
    deps.log.error({ err, method: c.req.method, path: c.req.path }, 'request failed')
    return c.json({ error: 'internal' }, 500)
  })
  return app
}
