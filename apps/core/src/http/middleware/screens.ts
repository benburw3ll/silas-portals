// The screens listener's guards (#75, #99, ADR-0019). Behind `tailscale serve` every request comes
// from 127.0.0.1, so the port tells a screen from the hub's own apps, never an address or the Host.
// - Host: exactly the hub's private name (`privateHost` in config.json). Origin, when sent: only
//   https://<privateHost>. A private name that is itself a loopback address with a port (dev and
//   tests only) is served over plain http, and its Origin is http://<privateHost>.
// - Tokens: a device's or its child's only (#75). One that holds a hub-only scope (admin), or any
//   other kind, is refused whatever the route. Every /v1 answer is `no-store`.
// - The device cookie (#99) works here only. Browsers send no Origin on a same-origin GET or HEAD,
//   so: a GET or HEAD passes with no Origin or ours, and a Sec-Fetch-Site, when sent, of
//   same-origin; every other method needs our Origin; the event socket's upgrade always needs it
//   (cross-site WebSocket hijacking).
// - A credential that fails counts against the listener's throttle on them (auth/pairing.ts).
import type { MiddlewareHandler } from 'hono'
import { getCookie } from 'hono/cookie'
import type { Throttle } from '../../auth/pairing.ts'
import { HUB_ONLY_SCOPES, RETIRED_SCOPES } from '../../auth/scopes.ts'
import type { TokenRegistry } from '../../auth/tokens.ts'
import type { Logger } from '../../log.ts'
import { bearerToken, type AuthVariables } from './auth.ts'

/** The browser's device token: HttpOnly, Secure, SameSite=Strict, Path=/, no Domain. */
export const DEVICE_COOKIE = '__Host-silas-device'

/** A loopback address with a port: dev and tests only, served over plain http. */
export const isLoopbackHost = (host: string): boolean =>
  /^(127\.0\.0\.1|localhost):\d{1,5}$/.test(host)

/** The one Origin the screens listener allows. */
export const screensOrigin = (host: string): string =>
  `${isLoopbackHost(host) ? 'http' : 'https'}://${host}`

/** The header `tailscale serve` adds to a request that came through Funnel. */
export const FUNNEL_HEADER = 'tailscale-funnel-request'

/** Host, Funnel and Origin, before anything else on the screens listener. */
export function screensGuard(host: string): MiddlewareHandler {
  const origin = screensOrigin(host)
  return async (c, next) => {
    // @hono/node-server builds the request URL from the Host header.
    if (new URL(c.req.url).host !== host) return c.json({ error: 'forbidden_host' }, 403)
    // `tailscale serve` marks a request that came in through Funnel, from the open internet: the
    // screens are for the owner's tailnet only (docs/setup/private-network.md).
    if (c.req.header(FUNNEL_HEADER) !== undefined) return c.json({ error: 'forbidden_funnel' }, 403)
    const sent = c.req.header('origin')
    if (sent !== undefined && sent !== origin) return c.json({ error: 'forbidden_origin' }, 403)
    await next()
    return undefined
  }
}

/** API answers to a screen are never kept: not by the browser, not by anything between. */
export const noStore: MiddlewareHandler = async (c, next) => {
  await next()
  c.res.headers.set('cache-control', 'no-store')
}

/** Why a request may not use the cookie, or null when it may (the rules at the top). */
export function cookieRefusal(
  header: (name: string) => string | undefined,
  method: string,
  origin: string,
): string | null {
  const sent = header('origin')
  const upgrade = header('upgrade')?.toLowerCase() === 'websocket'
  if (upgrade || (method !== 'GET' && method !== 'HEAD')) {
    return sent === origin ? null : 'forbidden_origin'
  }
  if (sent !== undefined && sent !== origin) return 'forbidden_origin'
  const site = header('sec-fetch-site')
  return site === undefined || site === 'same-origin' ? null : 'forbidden_site'
}

/**
 * The screens listener's token gate: a device's or child's token from `Authorization: Bearer`, the
 * socket's `bearer.` subprotocol or the device cookie. 401 without one; 401 (429 once the throttle
 * is full) for one that fails; 403 for a hub-only token or one of another kind.
 */
export function screensToken(
  registry: TokenRegistry,
  opts: { host: string; throttle: Throttle; log: Logger },
): MiddlewareHandler<{ Variables: AuthVariables }> {
  const origin = screensOrigin(opts.host)
  return async (c, next) => {
    const header = (name: string) => c.req.header(name)
    let token = bearerToken(header)
    const via = token === undefined ? 'cookie' : 'bearer'
    if (token === undefined) {
      const cookie = getCookie(c, DEVICE_COOKIE)
      if (cookie !== undefined) {
        const refused = cookieRefusal(header, c.req.method, origin)
        if (refused !== null) return c.json({ error: refused }, 403)
        token = cookie
      }
    }
    if (token === undefined) return c.json({ error: 'unauthorized' }, 401)
    const info = registry.verify(token)
    if (info === null) {
      if (!opts.throttle.hit()) return c.json({ error: 'too_many_attempts' }, 429)
      return c.json({ error: 'unauthorized' }, 401)
    }
    const hubOnly = info.scopes.some((s) => HUB_ONLY_SCOPES.includes(s))
    if (hubOnly || (info.kind !== 'device' && info.kind !== 'child')) {
      // Its id only: a hub token on this port is a mistake, or someone holding one.
      opts.log.warn({ token: info.id }, 'a hub-only token came to the screens listener')
      return c.json({ error: 'hub_only', message: 'Open this on the hub.' }, 403)
    }
    const retired = info.scopes.find((s) => RETIRED_SCOPES.includes(s))
    if (retired !== undefined) return c.json({ error: 'forbidden', scope: retired }, 403)
    registry.touch(info).catch((err: unknown) => {
      opts.log.warn(
        { err: err instanceof Error ? err.name : 'unknown' },
        "couldn't note a device's use",
      )
    })
    // As the use just noted left it: whoami says the end this use moved (ADR-0100).
    c.set('auth', registry.byId(info.id) ?? info)
    c.set('via', via)
    await next()
    return undefined
  }
}

/** What ends the device cookie in the browser: the same name and attributes, gone at once. */
export const CLEARED_DEVICE_COOKIE = `${DEVICE_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict`

/**
 * The cookie /v1/pair sets for a browser: the device token, until its end. HttpOnly, so no script
 * reads it; SameSite=Strict and the Origin rules above, so no other site uses it.
 */
export const deviceCookie = (token: string, expiresAt: string, now: Date): string =>
  [
    `${DEVICE_COOKIE}=${token}`,
    'Path=/',
    `Max-Age=${String(Math.max(0, Math.floor((Date.parse(expiresAt) - now.getTime()) / 1000)))}`,
    'Secure',
    'HttpOnly',
    'SameSite=Strict',
  ].join('; ')
