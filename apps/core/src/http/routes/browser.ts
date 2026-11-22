// The browser link's routes (ADR-0051, #1015).
//
// /v1/browser/socket: the native messaging host (tools/browser-host.ts) connects here with the
// link's token, under subprotocols ["silas.browser.v1", "bearer.<token>"], and passes messages
// between core and the Silas extension: core's asks out, the extension's hello, state and page
// pieces back (plugins/browser.ts has their shapes). Only a token that holds exactly the
// `browser` scope may open it: admin can't, since nothing but the extension answers asks.
//
// /v1/browser-link: the hub's Settings row (admin only): GET the link's state, POST to link a
// browser, DELETE to unlink it. They run the same code as `cli browser link|unlink|status`.
//
// A `browser` token reaches nothing else: `browserOnly()` refuses it on every other /v1 route,
// the events stream and the token-only listings included.
import { upgradeWebSocket } from '@hono/node-server'
import { Hono, type MiddlewareHandler } from 'hono'
import type { WSContext } from 'hono/ws'
import { ADMIN, BROWSER } from '../../auth/scopes.ts'
import type { Logger } from '../../log.ts'
import type { BrowserLinkOps } from '../../ops/browser-link.ts'
import type { BrowserService, BrowserSource } from '../../plugins/browser.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

export const BROWSER_PROTOCOL = 'silas.browser.v1'

/** Path prefix the `browser` scope may reach. */
const SOCKET_PREFIX = '/v1/browser/'

/** 403 for a `browser` token anywhere but /v1/browser/*. Use after requireToken. */
export function browserOnly(): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    const { scopes } = c.get('auth')
    if (scopes.includes(BROWSER) && !c.req.path.startsWith(SOCKET_PREFIX)) {
      return c.json({ error: 'forbidden', scope: BROWSER }, 403)
    }
    await next()
    return undefined
  }
}

/** Exactly the `browser` scope: requireScope lets admin through, and admin answers no asks. */
const exactlyBrowser = (): MiddlewareHandler<{ Variables: AuthVariables }> => async (c, next) => {
  if (!c.get('auth').scopes.includes(BROWSER)) {
    return c.json({ error: 'forbidden', scope: BROWSER }, 403)
  }
  await next()
  return undefined
}

export function browserSocketRoutes(
  service: BrowserService | null,
  log: Logger,
): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(exactlyBrowser())
  r.get(
    '/socket',
    upgradeWebSocket(
      () => {
        let handle: ReturnType<BrowserService['attach']> | null = null
        return {
          onOpen(_evt: unknown, ws: WSContext) {
            if (service === null) {
              ws.close(1013, 'no browser link in this core')
              return
            }
            handle = service.attach({
              send: (message) => {
                if (ws.readyState === 1) ws.send(JSON.stringify(message))
              },
              close: () => {
                ws.close(1000, 'replaced')
              },
            })
          },
          // Typed by hand: hono's MessageEvent type needs the DOM lib, which core doesn't load.
          onMessage(evt: { data: unknown }) {
            if (typeof evt.data === 'string') handle?.receive(evt.data)
          },
          onClose() {
            handle?.detach()
            handle = null
          },
          onError() {
            log.warn({}, 'browser socket error')
          },
        }
      },
      {
        onError: (err) => {
          log.error({ err: err instanceof Error ? err.name : 'unknown' }, 'browser socket failed')
        },
      },
    ),
  )
  return r
}

export function browserLinkRoutes(
  link: BrowserLinkOps,
  source: BrowserSource | null,
): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))
  const view = async () => ({ ...(await link.status()), live: source?.view() ?? null })
  r.get('/', async (c) => c.json(await view()))
  r.post('/', async (c) => {
    await link.link()
    return c.json(await view())
  })
  r.delete('/', async (c) => {
    await link.unlink()
    return c.json(await view())
  })
  return r
}
