// What a token may do. "admin" can do everything; other scopes are exact strings such as
// "plugin:usage", or a prefix wildcard such as "plugin:*".
import { z } from 'zod'
import { RESERVED_IDS } from '../plugins/registry.ts'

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
 * The desktop's layout (#75): /v1/layout, its reads and writes, besides `admin`, and what the
 * `scene` scope reads. A paired screen gets it, so a screen can show and arrange the portals.
 */
export const LAYOUT = 'layout'

/**
 * Scopes the screens listener (ADR-0019, #75) refuses, whatever the route: they belong to
 * programs on the hub machine itself, never to a paired screen. No device or child may hold one.
 */
export const HUB_ONLY_SCOPES: readonly string[] = Object.freeze([ADMIN])

/**
 * A paired screen's scopes unless the owner picks fewer (#75): every portal and the layout.
 * Never `admin`; a portal's sign-in and connect actions stay on the hub whatever the scopes
 * (`hubOnly` in the action's contract), and core's and Silas's own actions and topics too.
 */
export const DEVICE_SCOPES: readonly string[] = Object.freeze(['plugin:*', LAYOUT])

/**
 * Another portal's reads that a portal's own page makes from a screen (#75), by that portal's id.
 * A device or child holding exactly `plugin:<id>` may call these and nothing else of `<id>`'s
 * `uses`, nor hear its `listens`: those serve the portal's server code (`ctx.call`, listeners)
 * and the hub's own windows (ADR-0026), so a device paired with `--portals` reaches those portals,
 * not what they use. Each entry must be in the portal's `uses` and a read (`mutates: false`);
 * `http/routes/actions.ts` checks both. Core's actions a portal names (PORTAL_CORE_ACTIONS) have
 * their own door. `test/screens.test.ts` reads every portal's page for the names it calls.
 */
export const SCREEN_PAGE_READS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  // Red Light's lock rules: the bulbs to pick from, an old room rule's room name, and the Daily
  // items its bulb box can name (ADR-0094).
  ['red-light', new Set(['hue.lights', 'hue.rooms', 'todo.dailyItems'])],
  // A Daily item's red light (ADR-0094): the bulbs to pick from and to name on its chip.
  ['todo', new Set(['hue.lights'])],
])

/**
 * Whether a device may be paired with `scope`: a portal's, the layout, or the scene's read; never
 * `plugin:<id>` for core's or Silas's own ids (RESERVED_IDS, #75).
 */
export function deviceMayHold(scope: string): boolean {
  if (scope === LAYOUT || scope === SCENE || scope === 'plugin:*') return true
  const id = /^plugin:([a-z][a-z0-9-]*)$/.exec(scope)?.[1]
  return id !== undefined && !RESERVED_IDS.has(id)
}

export const Scope = z
  .string()
  .regex(/^(admin|[a-z][a-z0-9-]*(:([a-z0-9][a-z0-9.-]*|\*))*)$/, 'invalid scope')

/**
 * The scope for one plugin's actions and events; a portal's body and card windows get only their
 * own.
 */
export const pluginScope = (pluginId: string): string => `plugin:${pluginId}`

export function hasScope(granted: readonly string[], required: string): boolean {
  return granted.some(
    (g) =>
      g === ADMIN || g === required || (g.endsWith(':*') && required.startsWith(g.slice(0, -1))),
  )
}
