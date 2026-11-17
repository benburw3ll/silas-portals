// The real scene page (apps/ui/src/scene/Scene.tsx) over a stand-in core, for page captures:
// prototype.html?gate=live#style=door&frame=landscape&belt=9&state=idle (or style=classic,
// state=body or offline; off=1 adds a portal that is off). Dev only. The core answers the
// scene's own reads (the plugin list, the belt, each portal's glance) from the prototype's
// synthetic portals (data.ts), and the rects are the shell's for the style asked for.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider, createQueryClient } from '@silas/sdk/react'
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { MockCore } from '../../../../../packages/sdk/src/testing/mock-core.ts'
import { doorRects } from '../../scene/door.ts'
import { fallbackRects, Scene, type Rects } from '../../scene/Scene.tsx'
import { MONITORS } from '../geometry.ts'
import { PORTALS, type DoorPortal } from './data.ts'

const T0 = Date.UTC(2000, 0, 1)
const day = (i: number) => new Date(T0 + i * 86_400_000).toISOString().slice(0, 10)

/** A portal's line answer, and its one glance view in the core's shapes. */
function answers(p: DoorPortal): { line: object; view: string; glance: object } {
  const state = p.word === 'Set up in the hub' ? 'needs-setup' : 'ready'
  const at = new Date(T0).toISOString()
  const base = { portal: p.id, state, class: null, updatedAt: at }
  const line = {
    ...base,
    shape: 'line',
    view: 'line',
    payload: { value: '', state: state === 'ready' ? p.word : '', tone: p.tone },
  }
  const g = p.glance
  const glance =
    g.kind === 'line'
      ? line
      : g.kind === 'still'
        ? {
            ...base,
            shape: 'still',
            view: 'still',
            payload: { blob: null, caption: g.caption, state: '' },
          }
        : g.kind === 'graph'
          ? {
              ...base,
              shape: 'graph',
              view: 'graph',
              payload: {
                points: g.points.map((value, i) => ({ at: day(i), value })),
                value: g.value,
                change: g.delta,
              },
            }
          : {
              ...base,
              shape: 'due',
              view: 'due',
              payload: { title: g.item, at: null, state: g.when },
            }
  return { line, view: g.kind, glance }
}

function standIn(
  belt: number,
  limit: number,
  off: boolean,
): { client: CoreClient; mock: MockCore } {
  const mock = new MockCore()
  const portals = PORTALS.slice(0, Math.max(belt, 9))
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.pathname === '/v1/plugins') {
      return Promise.resolve(
        Response.json({
          plugins: portals.map((p) => ({
            id: p.id,
            name: p.name,
            widget: true,
            scene: { glyph: p.glyph, glance: [{ id: answers(p).view, shape: answers(p).view }] },
          })),
          // `off=1`: one invented portal switched off (#617), last in the collection.
          ...(off ? { off: [{ id: 'zorbulon', name: 'Zorbulon', glyph: 'lamp' }] } : {}),
        }),
      )
    }
    if (url.pathname === '/v1/layout/scene') {
      return Promise.resolve(
        Response.json({
          scene: {
            belt: { limit, order: portals.slice(0, belt).map((p) => p.id) },
            slots: { count: 0, views: [] },
          },
        }),
      )
    }
    const [, id, view] = /^\/v1\/portals\/([^/]+)\/glance\/([^/]+)$/.exec(url.pathname) ?? []
    const p = portals.find((x) => x.id === id)
    if (p !== undefined) {
      const a = answers(p)
      return Promise.resolve(Response.json(view === 'line' ? a.line : a.glance))
    }
    return mock.fetch(input, init)
  }
  const client = new CoreClient({
    baseUrl: 'http://core.test',
    token: mock.token,
    fetch,
    WebSocket: mock.WebSocket,
  })
  return { client, mock }
}

const onHash = (cb: () => void) => {
  window.addEventListener('hashchange', cb)
  return () => {
    window.removeEventListener('hashchange', cb)
  }
}

const shell = { focus: () => undefined, enter: () => undefined }

export function LiveScene() {
  const hash = useSyncExternalStore(onHash, () => location.hash)
  const q = new URLSearchParams(hash.slice(1))
  const frame = q.get('frame') === 'portrait' ? 'portrait' : 'landscape'
  const belt = Math.min(12, Math.max(1, Number(q.get('belt') ?? 9) || 9))
  const limit = Math.max(belt, Number(q.get('limit') ?? 0) || belt + 1)
  const mon = MONITORS[frame]
  const [W, H] = [Math.round(mon.width / mon.scale), Math.round(mon.height / mon.scale)]
  const style = q.get('style') === 'classic' ? 'classic' : 'door'
  // `state`: idle, body (the fourth portal's body open in the doorway) or offline.
  const state = q.get('state') ?? 'idle'
  const off = q.get('off') === '1'
  const { client, mock } = useMemo(() => standIn(belt, limit, off), [belt, limit, off])
  const queryClient = useMemo(() => createQueryClient(), [])
  const rects: Rects = useMemo(() => {
    const r = style === 'classic' ? fallbackRects(W, H, belt) : doorRects(W, H, belt, limit)
    const opened = PORTALS[3]?.id ?? null
    return state === 'body' ? { ...r, focusOpen: opened, focusInRing: true } : r
  }, [W, H, belt, limit, style, state])
  useEffect(() => {
    if (state === 'offline') mock.disconnect({ stayDown: true })
  }, [mock, state])
  return (
    <div
      style={{
        position: 'relative',
        width: W,
        height: H,
        overflow: 'hidden',
        // A plain stand-in desktop, as the prototype draws it.
        background: 'linear-gradient(160deg, #27324a, #141a29 55%, #0c0f18)',
      }}
      data-wb-family="glass"
      data-live
    >
      <CoreProvider client={client} queryClient={queryClient}>
        <Scene rects={rects} shell={shell} core={{ client, still: () => Promise.resolve(null) }} />
      </CoreProvider>
    </div>
  )
}
