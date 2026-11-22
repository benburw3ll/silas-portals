// The browser link's routes (ADR-0051, #1015).
//
// /v1/browser/socket: the native messaging host (tools/browser-host.ts) connects here with the
// link's token, under subprotocols ["silas.browser.v1", "bearer.<token>"], and passes messages
// between core and the Silas extension: core's asks out, the extension's hello, state and page
// pieces back (plugins/browser.ts has their shapes). Only a token that holds exactly the
// `browser` scope may open it: admin can't, since nothing but the extension answers asks.
//
// /v1/browser-link: the hub's Settings card and a portal's Set-up (ADR-0053): GET the link's
// state, with which of Chrome and Edge is installed and the default; POST to link a browser (once:
// a link already made stays); POST /guide to open core's own guide page in a browser; POST
// /extension to have the extension show its own page for one declared site; DELETE to unlink
// (admin only). They run the same code as `cli browser link|unlink|status`. An admin may call
// them, and a portal's own window (exactly `plugin:<id>`) for a portal that declares sites, naming
// only its own sites and seeing only them.
//
// A `browser` token reaches nothing else: `browserOnly()` refuses it on every other /v1 route,
// the events stream and the token-only listings included.
import { upgradeWebSocket } from '@hono/node-server'
import { LINK_BROWSERS, type PluginDef } from '@silas/sdk'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import type { WSContext } from 'hono/ws'
import { z } from 'zod'
import { ADMIN, BROWSER, pluginScope } from '../../auth/scopes.ts'
import type { Logger } from '../../log.ts'
import type { BrowserLauncher } from '../../ops/browser-launcher.ts'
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
                ws.close(1000, 'another browser holds the link')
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

const GuideBody = z.strictObject({ browser: z.enum(LINK_BROWSERS).optional() })
const ExtensionBody = z.strictObject({ host: z.string().max(253) })

/**
 * The sites a caller of /v1/browser-link may name, or null when it may not call it: an admin
 * every declared site; a portal's own window (a token with exactly `plugin:<id>`, no wildcard)
 * the sites that portal declares, when it declares any (its Set-up, ADR-0053).
 */
export function linkSitesOf(
  scopes: readonly string[],
  plugins: readonly PluginDef[],
): readonly string[] | null {
  const declared = (p: PluginDef) => p.manifest.browserHosts ?? []
  if (scopes.includes(ADMIN)) return [...new Set(plugins.flatMap(declared))]
  const own = plugins.filter((p) => scopes.includes(pluginScope(p.manifest.id)))
  const sites = [...new Set(own.flatMap(declared))]
  return sites.length === 0 ? null : sites
}

export function browserLinkRoutes(deps: {
  link: BrowserLinkOps
  source: BrowserSource | null
  /** Opens core's guide page in a browser (ADR-0053); none: nothing is installed. */
  launcher: BrowserLauncher
  plugins: readonly PluginDef[]
}): Hono<{ Variables: AuthVariables }> {
  const { link, source, launcher } = deps
  const r = new Hono<{ Variables: AuthVariables }>()
  const sitesOf = (c: Context<{ Variables: AuthVariables }>) =>
    linkSitesOf(c.get('auth').scopes, deps.plugins)
  r.use(async (c, next) => {
    if (sitesOf(c) === null) return c.json({ error: 'forbidden', scope: ADMIN }, 403)
    await next()
    return undefined
  })
  /** The link's view; a portal's window sees only its own sites of what the extension said. */
  const view = async (sites: readonly string[], admin: boolean) => {
    const status = await link.status()
    const live = source?.view() ?? null
    const mine = (hosts: readonly string[]) => hosts.filter((h) => sites.includes(h))
    return {
      ...status,
      seen: admin ? status.seen : null,
      browsers: await launcher.installed(),
      live:
        live === null || admin
          ? live
          : {
              ...live,
              allowed: mine(live.allowed),
              drawn: mine(live.drawn),
              drawnSites: mine(live.drawnSites),
              acting: mine(live.acting),
              actSites: mine(live.actSites),
              opening: live.opening !== null && sites.includes(live.opening) ? live.opening : null,
            },
    }
  }
  const answer = async (c: Context<{ Variables: AuthVariables }>) =>
    c.json(await view(sitesOf(c) ?? [], c.get('auth').scopes.includes(ADMIN)))
  // One change to the link at a time. Two links at once (the hub's card and a body, or two
  // windows) would each revoke the other's token and could leave a link the extension can never
  // use; a failed one would unlink the other's.
  let turn: Promise<void> = Promise.resolve()
  const inTurn = (act: () => Promise<void>): Promise<void> => {
    const mine = turn.then(act)
    turn = mine.catch(() => undefined)
    return mine
  }
  r.get('/', answer)
  r.post('/', async (c) => {
    // The Set-up's Connect links once; a link already made stays, with its token.
    await inTurn(async () => {
      if (!(await link.status()).linked) await link.link()
    })
    return answer(c)
  })
  r.delete('/', requireScope(ADMIN), async (c) => {
    await inTurn(async () => {
      await link.unlink()
    })
    return answer(c)
  })
  // Opens core's own guide page (ADR-0053): nothing a caller gives is passed on but the browser.
  r.post('/guide', async (c) => {
    const body = GuideBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid_input' }, 400)
    if (!(await link.status()).linked) return c.json({ error: 'not_linked' }, 409)
    await link.writeGuide()
    return c.json({ opened: await launcher.openGuide(body.data.browser) })
  })
  // Has the extension show its own page for one site a portal declares (ADR-0053).
  r.post('/extension', async (c) => {
    const body = ExtensionBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid_input' }, 400)
    if (!(sitesOf(c) ?? []).includes(body.data.host)) {
      return c.json({ error: 'unknown_host' }, 400)
    }
    if (source === null) return c.json({ error: 'no_browser_link' }, 409)
    return c.json({ open: source.open(body.data.host) })
  })
  return r
}
