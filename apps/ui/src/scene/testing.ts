// A core for the scene's tests (#390): MockCore answers only the profile and actions, so the
// scene's three GET routes are stubbed here, with twenty invented portals, "Portal A" to
// "Portal T" (C needs setup), and a belt of limit 6 whose order lists all twenty: the page itself
// must keep to the limit. The door's tests (#595) set another limit, rename a portal and give
// each portal a line view of its own.
import { CoreClient } from '@silas/sdk/client'
import { MockCore } from '@silas/sdk/testing'

export const IDS = Array.from({ length: 20 }, (_, i) => `portal-${String.fromCharCode(97 + i)}`)
export const nameOf = (id: string) => `Portal ${id.slice(-1).toUpperCase()}`

export interface SceneCoreOptions {
  /** The belt's limit (6), and how many portals its order lists (all twenty). */
  limit?: number
  belt?: number
  /** Names in place of "Portal X", by id. */
  names?: Record<string, string>
  /** Each portal declares its line as a glance view, whose value names it. */
  views?: boolean
  /** Portals switched off (#617), listed under `off`. */
  off?: { id: string; name: string; glyph: string }[]
}

/** The client, the mock behind it, and every request it made as "METHOD /path". */
export function sceneCore(opts: SceneCoreOptions = {}): {
  client: CoreClient
  calls: string[]
  mock: MockCore
} {
  const { limit = 6, belt = IDS.length, names = {}, views = false, off = [] } = opts
  const mock = new MockCore()
  const calls: string[] = []
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    calls.push(`${init?.method ?? 'GET'} ${url.pathname}`)
    if (url.pathname === '/v1/plugins') {
      return Promise.resolve(
        Response.json({
          plugins: IDS.map((id) => ({
            id,
            name: names[id] ?? nameOf(id),
            widget: true,
            scene: {
              glyph: id === 'portal-a' ? 'lamp' : 'generic',
              glance: views ? [{ id: 'line', shape: 'line' }] : [],
            },
          })),
          off,
        }),
      )
    }
    if (url.pathname === '/v1/layout/scene') {
      return Promise.resolve(
        Response.json({
          scene: { belt: { limit, order: IDS.slice(0, belt) }, slots: { count: 0, views: [] } },
        }),
      )
    }
    const line = /^\/v1\/portals\/([^/]+)\/glance\/line$/.exec(url.pathname)?.[1]
    if (line !== undefined) {
      return Promise.resolve(
        Response.json({
          shape: 'line',
          portal: line,
          view: 'line',
          state: line === 'portal-c' ? 'needs-setup' : 'ready',
          class: null,
          updatedAt: '2000-01-01T00:00:00.000Z',
          payload: { value: views ? `${line} reading` : '--', state: '', tone: 'neutral' },
        }),
      )
    }
    return mock.fetch(input, init)
  }
  const client = new CoreClient({
    baseUrl: 'http://core.test',
    token: mock.token,
    fetch,
    WebSocket: mock.WebSocket,
  })
  return { client, calls, mock }
}
