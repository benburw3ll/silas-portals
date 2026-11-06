import type { PluginDef } from '@silas/sdk'
import { Hono } from 'hono'
import { ADMIN } from '../../auth/scopes.ts'
import { MasterPatch, MasterSettingError, type MasterStore } from '../../masters/masters.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

/**
 * /v1/masters (admins only, ADR-0025): each running portal's master with the owner's values:
 * wants, `may` per action, nudge switches and the memory switch. PATCH /<id> changes some of
 * them; only the owner does that, never a plugin or Silas. It applies at the next message.
 */
export function masterRoutes(deps: {
  plugins: readonly PluginDef[]
  masters: MasterStore
  /** The actions switched off in the Assistant settings: they read as `never`. */
  toolsOff: () => ReadonlySet<string>
  /**
   * Takes the stored switch-offs of these actions out: the owner's choice in the masters card
   * replaces them (it replaced the tool switches, ADR-0025).
   */
  clearToolsOff: (actions: readonly string[]) => Promise<void>
}): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()
  r.use(requireScope(ADMIN))
  const mastered = () => deps.plugins.filter((p) => p.manifest.master !== undefined)

  r.get('/', async (c) => {
    await deps.masters.refresh()
    return c.json({ masters: mastered().map((p) => deps.masters.view(p, deps.toolsOff())) })
  })

  r.patch('/:id', async (c) => {
    const plugin = mastered().find((p) => p.manifest.id === c.req.param('id'))
    if (plugin === undefined) return c.json({ error: 'unknown_master' }, 404)
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'invalid_json' }, 400)
    }
    const patch = MasterPatch.safeParse(body)
    if (!patch.success) return c.json({ error: 'invalid_input', issues: patch.error.issues }, 400)
    try {
      await deps.masters.update(plugin, patch.data)
      await deps.clearToolsOff(Object.keys(patch.data.may ?? {}))
    } catch (err) {
      if (err instanceof MasterSettingError) {
        return c.json({ error: 'invalid_value', message: err.message }, 400)
      }
      throw err
    }
    return c.json(deps.masters.view(plugin, deps.toolsOff()))
  })

  return r
}
