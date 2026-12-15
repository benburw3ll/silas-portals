// What the scene page reads (#390, ADR-0030), under the window's read-only `scene` token, and
// nothing else: GET /v1/plugins (each portal's name, widget and glyph), GET /v1/layout/scene (the
// portal order, the slots and the kept bodies) and each portal's line view (its state): the free
// one, GET /v1/portals/<id>/glance/line, or the portal's own line view in its place (#703). The
// retained core.sceneChanged and core.glanceChanged say when to read again. No action is called
// and no portal code runs here.
import {
  COMPACT_STATE_TEXT,
  FREE_LINE_VIEW,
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
export const linePath = (id: string, view: string = FREE_LINE_VIEW) =>
  `/v1/portals/${encodeURIComponent(id)}/glance/${encodeURIComponent(view)}`

/**
 * A portal's line view (#703): its first view of the line shape. Core lists the free line only
 * for a portal with no line view of its own, so `line` is a 404 for one that has one (the
 * example's `today`), and its row would never leave loading or say "Set up".
 */
export const lineViewOf = (views: readonly { id: string; shape: GlanceShape }[] | undefined) =>
  views?.find((v) => v.shape === 'line')?.id ?? FREE_LINE_VIEW

const Plugins = z.object({
  plugins: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      widget: z.boolean(),
      scene: z
        .object({
          glyph: z.string(),
          // The views it declares (the console reads its `due` ones); an older core sends none.
          glance: z.array(z.object({ id: z.string(), shape: z.enum(GLANCE_SHAPES) })).optional(),
        })
        .optional(),
      // The portal it sits under as a tab (ADR-0068 decision 7); an older core sends none.
      tabOf: z.string().optional(),
    }),
  ),
  // The portals switched off (#617), listed last; an older core sends none.
  off: z.array(z.object({ id: z.string(), name: z.string(), glyph: z.string() })).optional(),
})
const SceneAnswer = z.object({
  scene: z.object({
    // The portal order (ADR-0039): every portal on, the saved order first. Its limit and the
    // gate's style are not read: the console is the only look and the rail is never cut.
    belt: z.object({ order: z.array(z.string()) }),
    slots: z.object({
      count: z.number(),
      views: z.array(z.object({ portal: z.string(), view: z.string() }).nullable()),
    }),
    // The portals whose bodies are kept open beside the console (#700); none from an older core.
    kept: z.object({ ids: z.array(z.string()) }).optional(),
  }),
  // The command bar's keys, and whether the shell could register them (null: not reported yet);
  // none from an older core.
  bar: z.object({ keys: z.string(), state: z.enum(['ok', 'taken']).nullable() }).optional(),
  // Whether a weekly report waits unread in the desktop chat (#147); none from an older core.
  brief: z.object({ unread: z.boolean() }).optional(),
})
/** The command bar's keys, as the console's control names them. */
export interface BarKeys {
  keys: string
  /** The shell couldn't register them: another app holds them. */
  taken: boolean
}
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
  /** Its `warn` is only that it needs setup (#1433): listed as wanting, never counted on the chip. */
  setup?: true
}

export interface Portal {
  id: string
  name: string
  glyph: string
  state: PortalState
  /** Its line view's value while it is ready (the console's rail, #697); none otherwise. */
  value?: string | undefined
  /** Its line is not read yet: a row's first read is no change (#1300). */
  loading?: true | undefined
  /** The glance views it declares, in its order. */
  views: { id: string; shape: GlanceShape }[]
  /** The portal it sits under as a tab (ADR-0068 decision 7): one rail row for the two (tabs.ts). */
  tabOf?: string | undefined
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
    return { word: STATE_WORDS.needsSetup, tone: 'warn', off: false, setup: true }
  if (line.state === 'failing') return { word: STATE_WORDS.failing, tone: 'bad', off: false }
  const tone = GLANCE_TONES.find((t) => t === line.payload?.tone) ?? 'good'
  const word = line.payload?.state ?? ''
  // A portal's own line that says it needs setup is the same: not about today.
  const setup = word === STATE_WORDS.needsSetup ? { setup: true as const } : {}
  return { word, tone, off: false, ...setup }
}

/** Calls `onEvent` with each payload of `topic`, the retained one first. */
function useTopic(client: CoreClient, topic: string, onEvent: (message: EventMessage) => void) {
  useEffect(() => client.events.subscribe(topic, onEvent), [client, topic, onEvent])
}

export interface SceneData {
  /** Every portal with a widget, the ones switched off last (#617). */
  portals: Portal[]
  /** The portal order's portals that are on, in that order. */
  belt: Portal[]
  slots: Slots
  /** The portals kept open beside the console (#700), by id. */
  kept: string[]
  /** The command bar's keys; null until read, or from a core that doesn't send them. */
  bar?: BarKeys | null
  /** A weekly report waits unread in the desktop chat (#147): the ticker names it while clear. */
  brief?: boolean
  online: boolean
  error: string | null
  /** The portal list's read alone (a screen's home, #99, may not read the layout). */
  list?: 'loading' | 'ready' | 'failed'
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
    queries: list.map((p) => {
      const path = linePath(p.id, lineViewOf(p.scene?.glance))
      return {
        queryKey: ['scene', path],
        queryFn: () => client.request('GET', path, LineAnswer),
      }
    }),
  })
  const [onScene] = useState(() => () => {
    void queryClient.invalidateQueries({ queryKey: ['scene', SCENE_PATH] })
  })
  // A changed view is read again if it is a portal's line view: only those are queries here.
  const [onGlance] = useState(() => (message: EventMessage) => {
    const changed = GlanceChanged.safeParse(message.payload)
    if (changed.success) {
      const path = linePath(changed.data.portal, changed.data.view)
      void queryClient.invalidateQueries({ queryKey: ['scene', path], exact: true })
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
    ...(lines[i]?.data === undefined ? { loading: true } : {}),
    views: p.scene?.glance ?? [],
    ...(p.tabOf === undefined ? {} : { tabOf: p.tabOf }),
  }))
  // Off ones last, unlit: their line isn't read (an off portal has none).
  const known = new Set(portals.map((p) => p.id))
  for (const p of plugins.data?.off ?? []) {
    if (known.has(p.id)) continue
    portals.push({ id: p.id, name: p.name, glyph: p.glyph, state: OFF, views: [] })
  }
  const byId = new Map(portals.map((p) => [p.id, p]))
  // Core already filters the order to the portals on; this keeps the page to its rule (present,
  // not off) whatever it is given.
  const belt = (scene.data?.scene.belt.order ?? []).flatMap((id) => {
    const p = byId.get(id)
    return p === undefined || p.state.off ? [] : [p]
  })
  const error = plugins.error ?? scene.error
  const slots = scene.data?.scene.slots ?? { count: 0, views: [] }
  const kept = scene.data?.scene.kept?.ids ?? []
  const keys = scene.data?.bar
  const bar = keys === undefined ? null : { keys: keys.keys, taken: keys.state === 'taken' }
  const brief = scene.data?.brief?.unread === true
  const listed = plugins.isSuccess ? 'ready' : plugins.isError ? 'failed' : 'loading'
  return {
    portals,
    belt,
    slots,
    kept,
    bar,
    brief,
    online,
    error: error?.message ?? null,
    list: listed,
  }
}
