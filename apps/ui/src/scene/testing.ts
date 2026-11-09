// A core for the scene's tests (#390): MockCore answers only the profile and actions, so the
// scene's three GET routes are stubbed here, with twenty invented portals, "Portal A" to
// "Portal T" (C needs setup), and a belt of limit 6 whose order lists all twenty: the page itself
// must keep to the limit.
import { CoreClient } from '@silas/sdk/client'
import { MockCore } from '@silas/sdk/testing'

export const IDS = Array.from({ length: 20 }, (_, i) => `portal-${String.fromCharCode(97 + i)}`)
export const nameOf = (id: string) => `Portal ${id.slice(-1).toUpperCase()}`

/** The client, and every request it made as "METHOD /path". */
export function sceneCore(): { client: CoreClient; calls: string[] } {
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
            name: nameOf(id),
            widget: true,
            scene: { glyph: id === 'portal-a' ? 'lamp' : 'generic', glance: [] },
          })),
        }),
      )
    }
    if (url.pathname === '/v1/layout/scene') {
      return Promise.resolve(
        Response.json({
          scene: { belt: { limit: 6, order: IDS }, slots: { count: 0, views: [] } },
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
          payload: { value: '--', state: '', tone: 'neutral' },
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
  return { client, calls }
}
