import type { MiddlewareHandler } from 'hono'
import { hasScope } from '../../auth/scopes.ts'
import type { TokenInfo, TokenRegistry } from '../../auth/tokens.ts'

/** Hono context variables set by requireToken. */
export interface AuthVariables {
  auth: TokenInfo
}

/** 401 unless the request carries `Authorization: Bearer <a known token>`. */
export function requireToken(
  registry: TokenRegistry,
): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    const header = c.req.header('authorization')
    const token =
      header?.startsWith('Bearer ') === true ? header.slice('Bearer '.length).trim() : undefined
    const info = registry.verify(token)
    if (info === null) return c.json({ error: 'unauthorized' }, 401)
    c.set('auth', info)
    await next()
    return undefined
  }
}

/** 403 unless the authenticated token has `scope` (or admin). Use after requireToken. */
export function requireScope(scope: string): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    if (!hasScope(c.get('auth').scopes, scope)) return c.json({ error: 'forbidden', scope }, 403)
    await next()
    return undefined
  }
}
