import type { MiddlewareHandler } from 'hono'
import { hasScope, RETIRED_SCOPES } from '../../auth/scopes.ts'
import type { TokenInfo, TokenRegistry } from '../../auth/tokens.ts'

/** Hono context variables set by requireToken. */
export interface AuthVariables {
  auth: TokenInfo
  /**
   * How the screens listener got the token (#75): a browser's HttpOnly cookie never becomes a
   * token a script can read. Unset on loopback.
   */
  via?: 'cookie' | 'bearer'
}

/** Browsers can't set headers on a WebSocket, so /v1/events takes the token as a subprotocol. */
export const BEARER_PROTOCOL_PREFIX = 'bearer.'

/** The token from `Authorization: Bearer`, or on a WebSocket upgrade from a "bearer." subprotocol. */
export function bearerToken(header: (name: string) => string | undefined): string | undefined {
  const auth = header('authorization')
  if (auth?.startsWith('Bearer ') === true) return auth.slice('Bearer '.length).trim()
  if (header('upgrade')?.toLowerCase() !== 'websocket') return undefined
  return header('sec-websocket-protocol')
    ?.split(',')
    .map((p) => p.trim())
    .find((p) => p.startsWith(BEARER_PROTOCOL_PREFIX))
    ?.slice(BEARER_PROTOCOL_PREFIX.length)
}

/**
 * 401 unless the request carries a known token (see bearerToken), and 403 for a token that names
 * a retired scope (RETIRED_SCOPES), which reaches no route at all.
 */
export function requireToken(
  registry: TokenRegistry,
): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    const info = registry.verify(bearerToken((name) => c.req.header(name)))
    if (info === null) return c.json({ error: 'unauthorized' }, 401)
    const retired = info.scopes.find((s) => RETIRED_SCOPES.includes(s))
    if (retired !== undefined) return c.json({ error: 'forbidden', scope: retired }, 403)
    c.set('auth', info)
    await next()
    return undefined
  }
}

/** 403 unless the authenticated token has `scope` (or admin). Use after requireToken. */
export function requireScope(scope: string): MiddlewareHandler<{ Variables: AuthVariables }> {
  return requireAnyScope(scope)
}

/** 403 unless the token has one of `scopes` (or admin); the first is the one the 403 names. */
export function requireAnyScope(
  ...scopes: [string, ...string[]]
): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    const granted = c.get('auth').scopes
    if (!scopes.some((s) => hasScope(granted, s))) {
      return c.json({ error: 'forbidden', scope: scopes[0] }, 403)
    }
    await next()
    return undefined
  }
}
