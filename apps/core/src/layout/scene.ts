// The desktop scene's event and its watch (#387, ADR-0030). A change publishes the retained
// `core.sceneChanged` with the whole scene, so the scene window follows a change made in the hub
// without a restart. Nothing here restarts core: the scene is the only mode (ADR-0039), so a
// `scene.mode` row, whatever it holds, changes nothing.
import type { PluginDef } from '@silas/sdk'
import type { EventBus } from '../events/bus.ts'
import { SCENE_CHANGED } from '../events/core-events.ts'
import type { Logger } from '../log.ts'
import type { Scene } from './settings.ts'
import type { LayoutStore } from './store.ts'

/** The portals the belt may show: the ones this core runs that have a widget, by id. */
export const scenePortals = (
  plugins: readonly PluginDef[],
  widgets: ReadonlySet<string>,
): string[] => plugins.map((p) => p.manifest.id).filter((id) => widgets.has(id))

/** JSON with every object's keys sorted, so two equal scenes compare equal whatever the order. */
const canonical = (v: unknown): string =>
  JSON.stringify(v, (_, x: unknown) =>
    typeof x === 'object' && x !== null && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b)))
      : x,
  )

/** Whether a published payload holds this scene, its time aside. */
const same = (payload: unknown, scene: Scene): boolean =>
  typeof payload === 'object' &&
  payload !== null &&
  canonical({ ...payload, at: null }) === canonical({ ...scene, at: null })

/**
 * Publishes the scene as retained state, unless it is what was last published. `always` publishes
 * it anyway, with the new time: a kept body's saved place (ADR-0046) isn't in the payload, so its
 * change still tells the readers to read the layout again.
 */
export function publishScene(bus: EventBus, scene: Scene, at: Date, always = false): void {
  const [last] = bus.retainedFor([SCENE_CHANGED.topic])
  if (!always && last !== undefined && same(last.payload, scene)) return
  const payload = SCENE_CHANGED.payload.parse({ ...scene, at: at.toISOString() })
  bus.publish(SCENE_CHANGED.topic, payload, { retain: SCENE_CHANGED.retain })
}

/**
 * Publishes the scene once at start, then looks at it every `everyMs`: a change made outside
 * this core's routes (`cli layout scene set` while core runs) is published too. Returns the stop.
 */
export function watchScene(opts: {
  store: LayoutStore
  bus: EventBus
  portals: () => readonly string[]
  everyMs: number
  now: () => Date
  log: Logger
}): () => void {
  let stopped = false
  let busy = false
  const tick = async () => {
    const scene = await opts.store.scene(opts.portals())
    if (stopped) return
    publishScene(opts.bus, scene, opts.now())
  }
  const run = () => {
    if (busy || stopped) return
    busy = true
    tick().then(
      () => {
        busy = false
      },
      (err: unknown) => {
        busy = false
        opts.log.warn({ err }, "couldn't read the scene's settings")
      },
    )
  }
  const timer = setInterval(run, opts.everyMs)
  timer.unref()
  run()
  const stop = () => {
    stopped = true
    clearInterval(timer)
  }
  return stop
}
