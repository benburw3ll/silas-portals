// What the scene page reads (#390, ADR-0030), under the window's read-only `scene` token, and
// nothing else: GET /v1/plugins (each portal's name, widget and glyph), GET /v1/layout/scene (the
// belt) and each portal's free line view, GET /v1/portals/<id>/glance/line (its state). The
// retained core.sceneChanged and core.glanceChanged say when to read again. No action is called
// and no portal code runs here.
import {
  COMPACT_STATE_TEXT,
  GLANCE_SHAPES,
  GLANCE_TONES,
  type GlanceShape,
  type GlanceTone,
} from '@silas/sdk'
import type { CoreClient, EventMessage } from '@silas/sdk/client'
import { useConnection, useCore } from '@silas/sdk/react'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'

export const SCENE_CHANGED = 'core.sceneChanged'
export const GLANCE_CHANGED = 'core.glanceChanged'
const SCENE_PATH = '/v1/layout/scene'
export const linePath = (id: string) => `/v1/portals/${encodeURIComponent(id)}/glance/line`

const Plugins = z.object({
  plugins: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      widget: z.boolean(),
      scene: z
        .object({
          glyph: z.string(),
          // The views it declares (#595: the door's board shows one); an older core sends none.
          glance: z.array(z.object({ id: z.string(), shape: z.enum(GLANCE_SHAPES) })).optional(),
        })
        .optional(),
    }),
  ),
  // The portals switched off (#617), for the collection; an older core sends none.
  off: z.array(z.object({ id: z.string(), name: z.string(), glyph: z.string() })).optional(),
})
const SceneAnswer = z.object({
  scene: z.object({
    // The gate's style (#694): with no shell, the page draws the console when it says so.
    gate: z.object({ style: z.string() }).optional(),
    belt: z.object({ limit: z.number(), order: z.array(z.string()) }),
    slots: z.object({
      count: z.number(),
      views: z.array(z.object({ portal: z.string(), view: z.string() }).nullable()),
    }),
    // The portals whose bodies are kept open beside the console (#700); none from an older core.
    kept: z.object({ ids: z.array(z.string()) }).optional(),
  }),
})
export type Slots = z.infer<typeof SceneAnswer>['scene']['slots']
const LineAnswer = z.object({
  state: z.string(),
  payload: z
    .object({ value: z.string().optional(), state: z.string(), tone: z.string() })
    .nullable(),
})
const GlanceChanged = z.object({ portal: z.string(), view: z.string() })

/**
 * The scene's state words: COMPACT_STATE_TEXT's, plus "Off" and "Waiting for your OK" (the issue's
 * list). A live portal says nothing beyond its own line's state text.
 */
export const STATE_WORDS = {
  ...COMPACT_STATE_TEXT,
  off: 'Off',
  waiting: 'Waiting for your OK',
} as const

export interface PortalState {
  word: string
  tone: GlanceTone
  /** Off: shown, never opened. */
  off: boolean
}

export interface Portal {
  id: string
  name: string
  glyph: string
  state: PortalState
  /** Its line view's value while it is ready (the console's rail, #697); none otherwise. */
  value?: string | undefined
  /** The glance views it declares, in its order. */
  views: { id: string; shape: GlanceShape }[]
}

const LOADING: PortalState = { word: '', tone: 'neutral', off: false }
const OFF: PortalState = { word: STATE_WORDS.off, tone: 'neutral', off: true }

/** A portal's state from its line view; offline while core can't be reached. */
export function stateOf(
  line: z.infer<typeof LineAnswer> | undefined,
  online: boolean,
): PortalState {
  if (!online) return { word: STATE_WORDS.offline, tone: 'neutral', off: false }
  if (line === undefined) return LOADING
  if (line.state === 'needs-setup')
    return { word: STATE_WORDS.needsSetup, tone: 'warn', off: false }
  if (line.state === 'failing') return { word: STATE_WORDS.failing, tone: 'bad', off: false }
  const tone = GLANCE_TONES.find((t) => t === line.payload?.tone) ?? 'good'
  return { word: line.payload?.state ?? '', tone, off: false }
}

/** Calls `onEvent` with each payload of `topic`, the retained one first. */
function useTopic(client: CoreClient, topic: string, onEvent: (message: EventMessage) => void) {
  useEffect(() => client.events.subscribe(topic, onEvent), [client, topic, onEvent])
}

export interface SceneData {
  /** Every portal with a widget: the collection, the ones switched off last (#617). */
  portals: Portal[]
  /** The belt's portals, in order, at most its limit. */
  belt: Portal[]
  limit: number
  slots: Slots
  /** The gate's style as core says it (#697), for the page with no shell; undefined until read. */
  style?: string | undefined
  /** The portals kept open beside the console (#700), by id. */
  kept: string[]
  online: boolean
  error: string | null
}

/** A ready line's value, unless it is the free line's '--'. */
const valueOf = (line: z.infer<typeof LineAnswer> | undefined, online: boolean) => {
  const value = line?.payload?.value
  const ready = online && line?.state !== 'needs-setup' && line?.state !== 'failing'
  return ready && value !== undefined && value !== '' && value !== '--' ? value : undefined
}

/** The portals, the belt and each portal's state, kept current by core's events. */
export function useSceneData(): SceneData {
  const client = useCore()
  const queryClient = useQueryClient()
  const online = useConnection() !== 'offline'
  const plugins = useQuery({
    queryKey: ['scene', '/v1/plugins'],
    queryFn: () => client.request('GET', '/v1/plugins', Plugins),
  })
  const scene = useQuery({
    queryKey: ['scene', SCENE_PATH],
    queryFn: () => client.request('GET', SCENE_PATH, SceneAnswer),
  })
  const list = (plugins.data?.plugins ?? []).filter((p) => p.widget)
  const lines = useQueries({
    queries: list.map((p) => ({
      queryKey: ['scene', linePath(p.id)],
      queryFn: () => client.request('GET', linePath(p.id), LineAnswer),
    })),
  })
  const [onScene] = useState(() => () => {
    void queryClient.invalidateQueries({ queryKey: ['scene', SCENE_PATH] })
  })
  const [onGlance] = useState(() => (message: EventMessage) => {
    const changed = GlanceChanged.safeParse(message.payload)
    if (changed.success && changed.data.view === 'line') {
      void queryClient.invalidateQueries({ queryKey: ['scene', linePath(changed.data.portal)] })
    }
  })
  useTopic(client, SCENE_CHANGED, onScene)
  useTopic(client, GLANCE_CHANGED, onGlance)
  // Back from offline: what changed meanwhile is read again.
  const wasOnline = useRef(online)
  useEffect(() => {
    if (online && !wasOnline.current) void queryClient.invalidateQueries({ queryKey: ['scene'] })
    wasOnline.current = online
  }, [online, queryClient])

  const portals = list.map((p, i): Portal => ({
    id: p.id,
    name: p.name,
    glyph: p.scene?.glyph ?? 'generic',
    state: stateOf(lines[i]?.data, online),
    value: valueOf(lines[i]?.data, online),
    views: p.scene?.glance ?? [],
  }))
  // Off ones last, unlit: their line isn't read (an off portal has none) and they never equip.
  const known = new Set(portals.map((p) => p.id))
  for (const p of plugins.data?.off ?? []) {
    if (known.has(p.id)) continue
    portals.push({ id: p.id, name: p.name, glyph: p.glyph, state: OFF, views: [] })
  }
  const byId = new Map(portals.map((p) => [p.id, p]))
  const limit = scene.data?.scene.belt.limit ?? 6
  // Core already filters the order to the portals on and cuts it; this keeps the page to its rule
  // (present, not off, at most the limit) whatever it is given.
  const belt = (scene.data?.scene.belt.order ?? [])
    .flatMap((id) => {
      const p = byId.get(id)
      return p === undefined || p.state.off ? [] : [p]
    })
    .slice(0, limit)
  const error = plugins.error ?? scene.error
  const slots = scene.data?.scene.slots ?? { count: 0, views: [] }
  const style = scene.data?.scene.gate?.style
  const kept = scene.data?.scene.kept?.ids ?? []
  return { portals, belt, limit, slots, style, kept, online, error: error?.message ?? null }
}
