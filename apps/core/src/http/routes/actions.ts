import { ownerOf, type ActionImpl } from '@silas/sdk'
import { Hono, type Context } from 'hono'
import { hasScope, pluginScope } from '../../auth/scopes.ts'
import type { PluginHost } from '../../plugins/host.ts'
import type { PluginRegistry } from '../../plugins/registry.ts'
import { actionSchemas } from '../../plugins/tools.ts'
import type { AuthVariables } from '../middleware/auth.ts'

type Ctx = Context<{ Variables: AuthVariables }>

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

/** /v1/actions: the actions this token may call (with JSON Schemas), and calling one. */
export function actionRoutes(host: PluginHost): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  const scopeFor = (name: string) => pluginScope(ownerOf(name))
  // Its plugins' own actions, or exactly an action one of them `uses` (an old alias of it too).
  const allowed = (c: Ctx, name: string) => {
    const { scopes } = c.get('auth')
    return (
      hasScope(scopes, scopeFor(name)) ||
      usedActions(scopes, host.registry).has(host.registry.resolveAction(name))
    )
  }

  r.get('/', (c) =>
    c.json({
      actions: host
        .actions()
        .filter((a) => allowed(c, a.contract.name))
        .map(describe),
    }),
  )

  r.post('/:name', async (c) => {
    const name = c.req.param('name')
    // Scope first, so a token can't probe which actions exist outside its plugins.
    if (!allowed(c, name)) return c.json({ error: 'forbidden', scope: scopeFor(name) }, 403)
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
    const outcome = await host.call(name, input, {
      signal: c.req.raw.signal,
      caller: { kind: 'http', id: c.get('auth').name },
    })
    if (outcome.ok) return c.json({ output: outcome.output })
    const { status, error, message, issues } = outcome
    return c.json({ error, message, issues }, status)
  })

  return r
}
