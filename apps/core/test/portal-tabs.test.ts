// A portal under another as a tab (ADR-0068 decision 7, #1258): core hands its `tabOf` to the
// scene (GET /v1/plugins) and to the hub (GET /v1/plugins/switches), so the console's rail and the
// Portals page can put it under that portal. Synthetic portals and a stand-in switch list only.
import { definePlugin, defineManifest, SDK_API_VERSION, type PluginDef } from '@silas/sdk'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { ADMIN, SCENE } from '../src/auth/scopes.ts'
import type { AuthVariables } from '../src/http/middleware/auth.ts'
import { pluginRoutes } from '../src/http/routes/plugins.ts'
import type { PortalSwitches } from '../src/plugins/switches.ts'

const portal = (id: string, name: string, tabOf?: string): PluginDef =>
  definePlugin({
    manifest: defineManifest({
      id,
      name,
      version: '0.1.0',
      description: 'A synthetic portal.',
      apiVersion: SDK_API_VERSION,
      ...(tabOf === undefined ? {} : { tabOf }),
    }),
  })

describe('a portal’s tabOf (ADR-0068 decision 7)', () => {
  it('reaches the scene and the hub, and only on the portal that has one', async () => {
    const plugins = [portal('zorb', 'Example Lights'), portal('quax', 'Example Game', 'zorb')]
    const switches = {
      off: () => Promise.resolve([]),
      list: () =>
        Promise.resolve(
          plugins.map(({ manifest: { id, name, description } }) => ({
            id,
            name,
            description,
            devOnly: false,
            experimental: null,
            on: true,
            chosen: null,
          })),
        ),
      portal: (id: string) => plugins.find((p) => p.manifest.id === id),
    } as unknown as PortalSwitches
    const app = (scopes: string[]) =>
      new Hono<{ Variables: AuthVariables }>()
        .use('*', async (c, next) => {
          c.set('auth', { scopes } as unknown as AuthVariables['auth'])
          await next()
        })
        .route('/v1/plugins', pluginRoutes(plugins, new Set(['zorb', 'quax']), switches))
    const read = async (scopes: string[], path: string) =>
      ((await (await app(scopes).request(path)).json()) as { plugins: Record<string, unknown>[] })
        .plugins
    const scene = await read([SCENE], '/v1/plugins')
    expect(scene.map((p) => [p.id, p.tabOf])).toEqual([
      ['zorb', undefined],
      ['quax', 'zorb'],
    ])
    const hub = await read([ADMIN], '/v1/plugins/switches')
    expect(hub.map((p) => [p.id, p.tabOf])).toEqual([
      ['zorb', undefined],
      ['quax', 'zorb'],
    ])
    expect(Object.hasOwn(hub[0] ?? {}, 'tabOf')).toBe(false)
  })
})
