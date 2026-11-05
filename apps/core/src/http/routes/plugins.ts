import type { PluginDef } from '@widgetbutler/sdk'
import { Hono } from 'hono'
import { hasScope, pluginScope } from '../../auth/scopes.ts'
import type { AuthVariables } from '../middleware/auth.ts'

/**
 * /v1/plugins: the loaded plugins this token may use, and whether each has a widget window.
 * The shell opens one widget window per plugin with `widget: true`. A plugin that depends on
 * something unofficial also has its `experimental` sentence.
 */
export function pluginRoutes(
  plugins: readonly PluginDef[],
  widgets: ReadonlySet<string>,
): Hono<{ Variables: AuthVariables }> {
  const r = new Hono<{ Variables: AuthVariables }>()

  r.get('/', (c) => {
    const { scopes } = c.get('auth')
    return c.json({
      plugins: plugins
        .filter(({ manifest }) => hasScope(scopes, pluginScope(manifest.id)))
        .map(({ manifest: { id, name, version, description, experimental } }) => ({
          id,
          name,
          version,
          description,
          widget: widgets.has(id),
          ...(experimental === undefined ? {} : { experimental }),
        })),
    })
  })

  return r
}
