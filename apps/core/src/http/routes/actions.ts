import { ownerOf, type ActionImpl } from '@silas/sdk'
import { Hono, type Context } from 'hono'
import { ADMIN, hasScope, pluginScope, SCREEN_PAGE_READS } from '../../auth/scopes.ts'
import { ownersDoorCaller, pressCaller, type PluginHost } from '../../plugins/host.ts'
import {
  mayNameCoreAction,
  PORTAL_CORE_ACTIONS,
  RESERVED_IDS,
  type PluginRegistry,
} from '../../plugins/registry.ts'
import { actionSchemas } from '../../plugins/tools.ts'
import { actionBodyLimit, limitBody, MAX_BODY_BYTES } from '../body-limit.ts'
import type { AuthVariables } from '../middleware/auth.ts'

type Ctx = Context<{ Variables: AuthVariables }>

/** What a paired screen hears for a sign-in, a connect or a pairing step: the hub's to take. */
const HUB_ONLY_MESSAGE = "Do this on the hub: a paired screen can't sign in, connect or pair."

const describe = ({ contract }: ActionImpl) => ({
  name: contract.name,
  description: contract.description,
  mutates: contract.mutates,
  tool: contract.tool,
  ...actionSchemas(contract),
})

/**
 * The actions a token may call besides its plugins' own (ADR-0026, #157): for each scope
 * `plugin:<id>` it holds exactly, `<id>`'s `uses`, aliases resolved. No new scope strings.
 */
export function usedActions(scopes: readonly string[], registry: PluginRegistry): Set<string> {
  const prefix = pluginScope('')
  const names = new Set<string>()
  for (const scope of scopes) {
    if (!scope.startsWith(prefix) || scope.endsWith('*')) continue
    for (const name of registry.usesOf(scope.slice(prefix.length))) names.add(name)
  }
  return names
}

/**
 * What a screen's token (#75, a device's or a child's) may call besides its portals' own: for each
 * scope `plugin:<id>` it holds exactly, the reads `<id>`'s page makes of other portals
 * (SCREEN_PAGE_READS) that are in `<id>`'s `uses` and are reads of a running portal. Never the
 * rest of `uses`, which is the portal's server code's and the hub's own windows' (ADR-0026).
 */
export function screenReads(
  scopes: readonly string[],
  registry: PluginRegistry,
  reads: ReadonlyMap<string, ReadonlySet<string>> = SCREEN_PAGE_READS,
): Set<string> {
  const prefix = pluginScope('')
  const names = new Set<string>()
  for (const scope of scopes) {
    if (!scope.startsWith(prefix) || scope.endsWith('*')) continue
    const id = scope.slice(prefix.length)
    const used = registry.usesOf(id)
    for (const name of reads.get(id) ?? []) {
      const resolved = registry.resolveAction(name)
      if (used.has(resolved) && registry.action(resolved)?.contract.mutates === false) {
        names.add(resolved)
      }
    }
  }
  return names
}

/**
 * Who opens the door to core's action `name` that a portal names (ADR-0037 conditions 1 and 2):
 * `admin` for the admin token, else the id of a portal whose exact `plugin:<id>` scope this token
 * holds, whose `uses` names `name`, and which PORTAL_CORE_ACTIONS pairs with `name`; null for
 * anyone else. Never a wildcard scope, never the token's name.
 */
export function coreActionDoor(
  scopes: readonly string[],
  name: string,
  registry: PluginRegistry,
): string | null {
  if (scopes.includes(ADMIN)) return ADMIN
  const prefix = pluginScope('')
  for (const scope of scopes) {
    if (!scope.startsWith(prefix) || scope.includes('*')) continue
    const id = scope.slice(prefix.length)
    if (mayNameCoreAction(name, id) && registry.usesOf(id).has(name)) return id
  }
  return null
}

/** /v1/actions: the actions this token may call (with JSON Schemas), and calling one. */
export function actionRoutes(host: PluginHost): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  const scopeFor = (name: string) => pluginScope(ownerOf(name))
  const isCoreForPortals = (name: string) =>
    PORTAL_CORE_ACTIONS.has(host.registry.resolveAction(name))
  // A sign-in, a connect or the hub's own setup stays on the hub (#75): a paired screen's token
  // never reaches one.
  const hubOnlyFor = (c: Ctx, name: string) =>
    c.get('auth').kind !== 'api' &&
    host.action(host.registry.resolveAction(name))?.contract.hubOnly === true
  // Its plugins' own actions, or exactly an action one of them `uses` (an old alias of it too):
  // what the token's scopes reach, the hub-only rule aside. Core's actions a portal names only
  // through their own door.
  const reachable = (c: Ctx, name: string) => {
    const { scopes, kind } = c.get('auth')
    // A screen doesn't reach core's or Silas's own actions through `plugin:*` (#75): only the
    // pairs a portal's own window may use (PORTAL_CORE_ACTIONS), through that portal's exact scope.
    if (
      (kind === 'device' || kind === 'child') &&
      RESERVED_IDS.has(ownerOf(host.registry.resolveAction(name))) &&
      !isCoreForPortals(name)
    ) {
      return false
    }
    if (isCoreForPortals(name)) {
      return coreActionDoor(scopes, host.registry.resolveAction(name), host.registry) !== null
    }
    if (hasScope(scopes, scopeFor(name))) return true
    // Another portal's action: a hub window's token through its portal's `uses`; a screen's only
    // the reads its portals' pages make (#75), so `--portals` means those portals.
    const others =
      kind === 'device' || kind === 'child'
        ? screenReads(scopes, host.registry)
        : usedActions(scopes, host.registry)
    return others.has(host.registry.resolveAction(name))
  }
  const allowed = (c: Ctx, name: string) => !hubOnlyFor(c, name) && reachable(c, name)

  r.get('/', (c) =>
    c.json({
      actions: host
        .actions()
        .filter((a) => allowed(c, a.contract.name))
        .map(describe),
    }),
  )

  // Core's action a portal names (ADR-0037): the door's refusals are audited too, and the call
  // goes to the host as the `http` caller with the portal id from the scope (or `admin`). The
  // owner's Never is read from that portal's master; the admin token is the owner's own.
  const callCoreAction = async (c: Ctx, name: string) => {
    const door = coreActionDoor(c.get('auth').scopes, name, host.registry)
    if (door === null) {
      await host.recordDoorRefusal(name, 'none', 'forbidden')
      return c.json({ error: 'forbidden', scope: pluginScope('<portal>') }, 403)
    }
    if (door !== ADMIN && (await host.mayForPortal(name, door)) === 'never') {
      await host.recordDoorRefusal(name, door, 'not_allowed')
      const message = `The owner set "${name}" to Never in its portal master.`
      return c.json({ error: 'not_allowed', message }, 409)
    }
    let input: unknown
    try {
      const text = await c.req.text()
      input = text.trim() === '' ? {} : JSON.parse(text)
    } catch {
      await host.recordDoorRefusal(name, door, 'invalid_json')
      return c.json({ error: 'invalid_json' }, 400)
    }
    const outcome = await host.call(name, input, {
      signal: c.req.raw.signal,
      caller: ownersDoorCaller(door),
    })
    if (outcome.ok) return c.json({ output: outcome.output })
    const { status, error, message, issues } = outcome
    return c.json({ error, message, issues }, status)
  }

  // The action's own body limit (body-limit.ts), for a token that may call it. Any other gets the
  // small one, so a limit never tells a token which actions exist outside its plugins.
  const limitFor = (c: Ctx, name: string) => {
    const action = allowed(c, name) ? host.action(host.registry.resolveAction(name)) : undefined
    return limitBody(action === undefined ? MAX_BODY_BYTES : actionBodyLimit(action.contract))
  }

  r.post('/:name', async (c, next) => await limitFor(c, c.req.param('name'))(c, next))
  r.post('/:name', async (c) => {
    const name = c.req.param('name')
    if (isCoreForPortals(name)) return await callCoreAction(c, host.registry.resolveAction(name))
    // Scope first, so a token can't probe which actions exist outside its plugins.
    if (!allowed(c, name)) {
      // A screen with the portal hears why, in words the portal shows as they are: the step is
      // the hub's (#75). One without it hears only no.
      if (hubOnlyFor(c, name) && reachable(c, name)) {
        return c.json({ error: 'hub_only', message: HUB_ONLY_MESSAGE }, 403)
      }
      return c.json({ error: 'forbidden', scope: scopeFor(name) }, 403)
    }
    // Another portal's action, reached through `uses`, still meets its `may` (#565): the owner's
    // Never holds for every portal's widget but its own, as it holds for `ctx.call`. One that
    // isn't running is left to `call()`, which answers `portal_off` or an unknown action.
    const used = !hasScope(c.get('auth').scopes, scopeFor(name))
    const running = host.action(host.registry.resolveAction(name)) !== undefined
    if (used && running && (await host.mayFor(name)) === 'never') {
      const message = `The owner set "${name}" to Never in its portal master.`
      return c.json({ error: 'not_allowed', message }, 409)
    }
    let input: unknown
    try {
      const text = await c.req.text()
      input = text.trim() === '' ? {} : JSON.parse(text)
    } catch {
      return c.json({ error: 'invalid_json' }, 400)
    }
    // Under the token's own scope the call is the owner's press (ADR-0067); another portal's
    // widget reaching this action through `uses` is an `http` caller and nothing more.
    const who = c.get('auth').name
    const outcome = await host.call(name, input, {
      signal: c.req.raw.signal,
      caller: used ? { kind: 'http', id: who } : pressCaller(who),
    })
    if (outcome.ok) return c.json({ output: outcome.output })
    const { status, error, message, issues } = outcome
    return c.json({ error, message, issues }, status)
  })

  return r
}
