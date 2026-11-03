// Loopback alone is not enough: a web page can make the browser send requests to 127.0.0.1, and
// DNS rebinding can point any name there. So only our own Host and our own Origins get through.
import type { MiddlewareHandler } from 'hono'

export interface HostOriginOptions {
  /** The port core listens on; read per request because it is only known after listen. */
  port: () => number
  allowedOrigins: readonly string[]
}

export function hostOriginGuard(opts: HostOriginOptions): MiddlewareHandler {
  return async (c, next) => {
    const port = String(opts.port())
    // @hono/node-server builds the request URL from the Host header.
    const { host } = new URL(c.req.url)
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
      return c.json({ error: 'forbidden_host' }, 403)
    }
    // Requests without an Origin (CLI, the shell) are fine: browsers always send one cross-origin.
    const origin = c.req.header('origin')
    if (origin === undefined) {
      await next()
      return undefined
    }
    if (!opts.allowedOrigins.includes(origin)) {
      return c.json({ error: 'forbidden_origin' }, 403)
    }
    // Our own windows are served from another origin than core's, so the browser asks first
    // (CORS). Answer for allowed origins only, before auth: a preflight carries no token.
    if (c.req.method === 'OPTIONS' && c.req.header('access-control-request-method') !== undefined) {
      return c.body(null, 204, {
        'access-control-allow-origin': origin,
        'access-control-allow-methods': CORS_METHODS,
        'access-control-allow-headers': CORS_HEADERS,
        'access-control-max-age': '600',
        vary: 'Origin',
      })
    }
    await next()
    c.res.headers.set('access-control-allow-origin', origin)
    c.res.headers.append('vary', 'Origin')
    return undefined
  }
}

const CORS_METHODS = 'GET, POST, PATCH, DELETE'
const CORS_HEADERS = 'authorization, content-type'
