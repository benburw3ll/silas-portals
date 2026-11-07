// What a token may do. "admin" can do everything; other scopes are exact strings such as
// "plugin:usage", or a prefix wildcard such as "plugin:*".
import { z } from 'zod'

export const ADMIN = 'admin'

/** Read-only: GET /v1/catalog and nothing else (#291). */
export const CATALOG = 'catalog'

export const Scope = z
  .string()
  .regex(/^(admin|[a-z][a-z0-9-]*(:([a-z0-9][a-z0-9.-]*|\*))*)$/, 'invalid scope')

/** The scope for one plugin's actions and events; widget windows get only their own. */
export const pluginScope = (pluginId: string): string => `plugin:${pluginId}`

export function hasScope(granted: readonly string[], required: string): boolean {
  return granted.some(
    (g) =>
      g === ADMIN || g === required || (g.endsWith(':*') && required.startsWith(g.slice(0, -1))),
  )
}
