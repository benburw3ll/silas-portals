// What a token may do. "admin" can do everything; other scopes are exact strings such as
// "plugin:usage", or a prefix wildcard such as "plugin:*".
import { z } from 'zod'

export const ADMIN = 'admin'

/** Read-only: GET /v1/catalog and nothing else (#291). */
export const CATALOG = 'catalog'

/**
 * The desktop scene window's, read-only (ADR-0030): GET /v1/layout/scene and core.sceneChanged
 * (#387); every portal's /v1/plugins entry, its glance views and core.glanceChanged (#388).
 */
export const SCENE = 'scene'

/**
 * The prompt's window (#504, ADR-0049, ADR-0050): GET /v1/commands, POST /v1/commands/run, the
 * plan's POST /v1/commands/plan, /plan/:id/run and /plan/:id/cancel (the desktop chat's plan
 * only), GET /v1/commands/chat (the scope's one read: the desktop chat's own turns and its open
 * plan, ADR-0050 decision 8) and POST /v1/commands/chat/reset (that chat only), and nothing
 * else: no route of it reads a portal's data by itself, changes a setting or runs a write
 * without the owner's press. It has no colon, so no wildcard grants it.
 */
export const COMMANDS = 'commands'

/**
 * Scopes no token may use any more. `browser` was the browser link's (ADR-0051), retired with it
 * (ADR-0091): a home linked before keeps that token's row until the owner revokes it, and
 * requireToken refuses it on every route, the token-only ones and the events stream included.
 */
export const RETIRED_SCOPES: readonly string[] = Object.freeze(['browser'])

/**
 * Scopes the screens listener (ADR-0019, not built yet) must refuse: they belong to programs on
 * the hub machine itself, never to a paired screen.
 */
export const HUB_ONLY_SCOPES: readonly string[] = Object.freeze([ADMIN])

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
