import type { PluginDef } from '@silas/sdk'
import { Hono } from 'hono'
import { ADMIN, pluginScope } from '../../auth/scopes.ts'
import { CORE_ACTION_CONTRACTS } from '../../masters/core-actions.ts'
import { MasterPatch, MasterSettingError, type MasterStore } from '../../masters/masters.ts'
import { requireScope, type AuthVariables } from '../middleware/auth.ts'

/**
 * /v1/masters (admins only, ADR-0025): each running portal's master with the owner's values:
 * wants, `may` per action, nudge switches and the memory switch. PATCH /<id> changes some of
 * them; only the owner does that, never a plugin or Silas. It applies at the next message.
 * A portal's own window (exactly `plugin:<id>`) may PATCH that portal's wants and nothing else:
 * the owner's choice in its body, such as a setting its Set-up asks for; it gets
 * the wants back, not the rest of the master.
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
  const mastered = () => deps.plugins.filter((p) => p.manifest.master !== undefined)

  r.get('/', requireScope(ADMIN), async (c) => {
    await deps.masters.refresh()
    return c.json({
      masters: mastered().map((p) => deps.masters.view(p, deps.toolsOff(), CORE_ACTION_CONTRACTS)),
    })
  })

  r.patch('/:id', async (c) => {
    const id = c.req.param('id')
    const { scopes } = c.get('auth')
    const admin = scopes.includes(ADMIN)
    // A portal's window: its own id exactly, never a wildcard.
    if (!admin && !scopes.includes(pluginScope(id))) {
      return c.json({ error: 'forbidden', scope: ADMIN }, 403)
    }
    const plugin = mastered().find((p) => p.manifest.id === id)
    if (plugin === undefined) return c.json({ error: 'unknown_master' }, 404)
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'invalid_json' }, 400)
    }
    const patch = MasterPatch.safeParse(body)
    if (!patch.success) return c.json({ error: 'invalid_input', issues: patch.error.issues }, 400)
    if (!admin && Object.keys(patch.data).some((k) => k !== 'wants')) {
      return c.json({ error: 'forbidden', scope: ADMIN }, 403)
    }
    try {
      await deps.masters.update(plugin, patch.data)
      await deps.clearToolsOff(Object.keys(patch.data.may ?? {}))
    } catch (err) {
      if (err instanceof MasterSettingError) {
        return c.json({ error: 'invalid_value', message: err.message }, 400)
      }
      throw err
    }
    const view = deps.masters.view(plugin, deps.toolsOff(), CORE_ACTION_CONTRACTS)
    return c.json(admin ? view : { wants: view.wants })
  })

  return r
}
