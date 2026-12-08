// The slots' data (#391, ADR-0030): each chosen view's answer from the glance routes, fetched on
// load, on its core.glanceChanged (the scene never hears "<id>.updated") and on a slow poll as a
// safety net. Stills come as bytes under the window's token and show through object URLs, revoked
// when replaced. Reads only GET /v1/plugins (the names, and which portals run) and the glance
// routes; it writes nothing.
import { GLANCE_SHAPES, type GlanceShape } from '@silas/sdk'
import { CoreError, type CoreClient } from '@silas/sdk/client'
import { glanceStateOf, type GlanceState } from '@silas/ui'
import { useEffect, useMemo, useRef, useState } from 'react'
import { z } from 'zod'

export const GLANCE_CHANGED = 'core.glanceChanged'
/** The safety net: every chosen view again this often, in case an event was missed. */
export const SLOT_POLL_MS = 5 * 60_000

export interface SlotView {
  portal: string
  view: string
}

const Shape = z.enum(GLANCE_SHAPES)
const PluginList = z.object({
  plugins: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      scene: z
        .object({
          // A view's own empty line (#838); an older core sends none.
          glance: z.array(z.object({ id: z.string(), shape: Shape, empty: z.string().optional() })),
        })
        .optional(),
    }),
  ),
})
const Answer = z.object({
  shape: Shape,
  state: z.string(),
  updatedAt: z.string(),
  payload: z.unknown(),
})
const Changed = z.object({ portal: z.string(), view: z.string() })

/** What one slot draws: its view, why it can't, or that its portal is off. */
export type SlotData =
  | { kind: 'loading'; name: string }
  | { kind: 'off'; name: string }
  | {
      kind: 'view'
      name: string
      shape: GlanceShape
      state: GlanceState
      payload: unknown
      updatedAt: Date | null
      src: string | null
      /** The view's own line under its empty headline (#838); null when it declares none. */
      empty: string | null
    }

export interface SlotCore {
  client: CoreClient
  /** The still's bytes for a glance path, under the window's token; null when there is none. */
  still: (path: string) => Promise<Blob | null>
}

interface Entry {
  answer: z.infer<typeof Answer> | null
  /** Core answered 404: it doesn't run this portal or view. */
  missing: boolean
  offline: boolean
  src: string | null
}

const keyOf = (v: SlotView) => `${v.portal}/${v.view}`
const glancePath = (v: SlotView) =>
  `/v1/portals/${encodeURIComponent(v.portal)}/glance/${encodeURIComponent(v.view)}`
const objectUrl = (blob: Blob): string | null =>
  typeof URL.createObjectURL === 'function' ? URL.createObjectURL(blob) : null
const revoke = (src: string | null) => {
  if (src !== null && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(src)
}

/** Each slot's data, in the order of `views`; null for an empty slot. */
export function useSlotViews(
  core: SlotCore | null,
  views: readonly (SlotView | null)[],
): (SlotData | null)[] {
  const [plugins, setPlugins] = useState<z.infer<typeof PluginList>['plugins'] | null>(null)
  const [entries, setEntries] = useState<ReadonlyMap<string, Entry>>(new Map())
  const live = useRef(new Map<string, Entry>())
  // The chosen views, once each, as a stable string: a reorder fetches nothing new.
  const wanted = useMemo(
    () => [...new Set(views.flatMap((v) => (v === null ? [] : [keyOf(v)])))].sort().join('\n'),
    [views],
  )

  useEffect(() => {
    if (core === null) return
    let stopped = false
    const chosen = wanted === '' ? [] : wanted.split('\n')
    // Views no longer chosen let their stills go.
    for (const [key, entry] of live.current) {
      if (!chosen.includes(key)) {
        revoke(entry.src)
        live.current.delete(key)
      }
    }
    const latest = new Map<string, number>()
    const putEntry = (key: string, entry: Entry) => {
      if (stopped) {
        revoke(entry.src)
        return
      }
      const old = live.current.get(key)
      if (old !== undefined && old.src !== entry.src) revoke(old.src)
      live.current.set(key, entry)
      setEntries(new Map(live.current))
    }
    const fetchOne = async (key: string) => {
      const slash = key.indexOf('/')
      const v = { portal: key.slice(0, slash), view: key.slice(slash + 1) }
      // Only the latest read of a view lands: an older answer arriving late is dropped.
      const seq = (latest.get(key) ?? 0) + 1
      latest.set(key, seq)
      const put = (k: string, entry: Entry) => {
        if (latest.get(k) === seq) putEntry(k, entry)
        else revoke(entry.src)
      }
      try {
        const answer = await core.client.request('GET', glancePath(v), Answer)
        let src: string | null = null
        // A still that isn't ready is never drawn, so its bytes aren't fetched either.
        if (answer.shape === 'still' && glanceStateOf(answer, 'still') === 'ready') {
          const blob = await core.still(`${glancePath(v)}/still`).catch(() => null)
          src = blob === null ? null : objectUrl(blob)
        }
        put(key, { answer, missing: false, offline: false, src })
      } catch (err) {
        if (err instanceof CoreError && err.status === 404) {
          put(key, { answer: null, missing: true, offline: false, src: null })
          return
        }
        // Offline: the last answer stays, said to be old, and its still is not shown as current.
        const old = live.current.get(key)
        put(key, { answer: old?.answer ?? null, missing: false, offline: true, src: null })
      }
    }
    const fetchPlugins = () =>
      core.client.request('GET', '/v1/plugins', PluginList).then(
        (p) => {
          if (!stopped) setPlugins(p.plugins)
        },
        () => {
          // The glance reads say offline; the names stay as they were.
        },
      )
    const all = () => {
      void fetchPlugins()
      for (const key of chosen) void fetchOne(key)
    }
    all()
    const unsubscribe = core.client.events.subscribe(GLANCE_CHANGED, (msg) => {
      const changed = Changed.safeParse(msg.payload)
      if (!changed.success) return
      const key = keyOf(changed.data)
      if (chosen.includes(key)) void fetchOne(key)
    })
    // Core restarted (a portal switch restarts it): read everything again once it's back.
    let opened = core.client.events.status === 'open'
    const unwatch = core.client.events.onStatus((status) => {
      if (status === 'open' && opened) all()
      if (status === 'open') opened = true
      // Core is gone (#827): every view is old at once, not at its next read, and its still is
      // not shown as current. The read on `open` above brings each one back.
      if (status === 'offline') {
        // Also when the first attempt never opened: the `open` that follows must read again.
        opened = true
        for (const [key, entry] of live.current) {
          if (!entry.offline) putEntry(key, { ...entry, offline: true, src: null })
        }
      }
    })
    const poll = setInterval(all, SLOT_POLL_MS)
    return () => {
      stopped = true
      unsubscribe()
      unwatch()
      clearInterval(poll)
    }
  }, [core, wanted])

  // On unmount, every still goes.
  useEffect(
    () => () => {
      for (const entry of live.current.values()) revoke(entry.src)
      live.current.clear()
    },
    [],
  )

  return views.map((v): SlotData | null => {
    if (v === null) return null
    const plugin = plugins?.find((p) => p.id === v.portal)
    const name = plugin?.name ?? v.portal
    const entry = entries.get(keyOf(v))
    // Off: the glance route says core doesn't run it, or it's missing from /v1/plugins and has no
    // answer yet. An answer from the glance route wins over an older plugin list.
    if (
      entry?.missing === true ||
      (plugins !== null && plugin === undefined && entry === undefined)
    ) {
      return { kind: 'off', name }
    }
    if (entry === undefined) return { kind: 'loading', name }
    const view = plugin?.scene?.glance.find((g) => g.id === v.view)
    const shape = view?.shape ?? entry.answer?.shape ?? 'line'
    const a = entry.answer
    return {
      kind: 'view',
      name,
      shape,
      state: entry.offline ? 'offline' : a === null ? 'failing' : glanceStateOf(a, shape),
      payload: a?.payload ?? null,
      updatedAt: a === null ? null : new Date(a.updatedAt),
      src: entry.offline ? null : entry.src,
      empty: view?.empty ?? null,
    }
  })
}
