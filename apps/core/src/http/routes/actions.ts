import { ownerOf, type ActionImpl } from '@widgetbutler/sdk'
import { Hono, type Context } from 'hono'
import { hasScope, pluginScope } from '../../auth/scopes.ts'
import type { PluginHost } from '../../plugins/host.ts'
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

/** /v1/actions: the actions this token may call (with JSON Schemas), and calling one. */
export function actionRoutes(host: PluginHost): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  const scopeFor = (name: string) => pluginScope(ownerOf(name))
  const allowed = (c: Ctx, name: string) => hasScope(c.get('auth').scopes, scopeFor(name))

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
    let input: unknown
    try {
      const text = await c.req.text()
      input = text.trim() === '' ? {} : JSON.parse(text)
    } catch {
      return c.json({ error: 'invalid_json' }, 400)
    }
    const outcome = await host.call(name, input, { signal: c.req.raw.signal })
    if (outcome.ok) return c.json({ output: outcome.output })
    const { status, error, message, issues } = outcome
    return c.json({ error, message, issues }, status)
  })

  return r
}
