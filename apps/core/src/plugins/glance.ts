// The portals' glance views (#388, ADR-0030): each a bounded projection of one portal's own data,
// served under that portal's scope or the scene's. Core builds the free `line` view from the
// portal's state and daily line; a declared view comes from the portal's `glance` hook within
// GLANCE_TIMEOUT_MS, its payload parsed (text cut, points capped) against its shape. Payloads are
// kept in memory per view and dropped on the portal's "<id>.updated", which publishes
// `core.glanceChanged` for each of its views; a view that failed is asked again after
// GLANCE_RETRY_MS, and reads of one view share its build until the next "<id>.updated", whose
// reads start one of the new data. Core writes nothing here; a hook reads its
// own portal's data (meal's may roll its day over first, as its dashboard read does).
import {
  BLOB_ID,
  freeLine,
  GLANCE_PAYLOADS,
  GLANCE_TIMEOUT_MS,
  isImageBlobType,
  LinePayload,
  sceneOf,
  type GlanceShape,
  type GlanceView,
  type Glyph,
  type PluginDef,
  type PortalStateName,
  type PortalStatus,
} from '@silas/sdk'
import { abortable } from '../abort.ts'
import type { EventBus } from '../events/bus.ts'
import { GLANCE_CHANGED } from '../events/core-events.ts'
import type { Logger } from '../log.ts'
import { cleanLine, hook } from '../masters/masters.ts'
import type { PluginHost } from './host.ts'
import { standInAnswer, standInViews, type StandIn } from './stand-ins.ts'

/** A payload older than this is built again, so a state that changed without an event shows. */
export const GLANCE_FRESH_MS = 60_000
/** A view whose hook failed or was late is asked again after this, not on every read. */
export const GLANCE_RETRY_MS = 10_000

/** One view as the routes answer it. */
export interface GlanceAnswer {
  /** The payload's shape: the view's, or `line` when the portal's state stands in for it. */
  shape: GlanceShape
  portal: string
  view: string
  /** The portal's state (#206). */
  state: PortalStateName
  /** The view's sensitivity class from the catalog (#106, #112), passed on; null until one is set. */
  class: string | null
  updatedAt: string
  payload: unknown
}

export interface GlanceDeps {
  host: Pick<PluginHost, 'context' | 'registry'>
  /** Each running portal's state, as the hub reads it (PortalStatuses). */
  statuses: { all(): Promise<ReadonlyMap<string, PortalStatus>> }
  /** Plugins with a widget: each has the free `line` view. */
  widgets: ReadonlySet<string>
  bus: EventBus
  log: Logger
  now?: () => Date
  /** Synthetic stand-ins (#395): answered from values made in memory, never a hook or a context. */
  standIns?: readonly StandIn[]
}

export class GlanceService {
  readonly #deps: GlanceDeps
  readonly #now: () => Date
  readonly #cache = new Map<
    string,
    { answer: GlanceAnswer; at: number; gen: number; ttl: number }
  >()
  /**
   * The view being built now and the generation it began in, so concurrent reads share one hook
   * run; a read after "<id>.updated" never joins a build of the data from before it.
   */
  readonly #building = new Map<string, { gen: number; promise: Promise<GlanceAnswer> }>()
  /** Goes up with each "<id>.updated": a payload built in an older generation is not kept. */
  readonly #gens = new Map<string, number>()

  constructor(deps: GlanceDeps) {
    this.#deps = deps
    this.#now = deps.now ?? (() => new Date())
    for (const p of deps.host.registry.plugins) {
      const id = p.manifest.id
      const views = this.views(id)?.glance ?? []
      if (views.length === 0) continue
      deps.bus.subscribe([`${id}.updated`], () => {
        this.#gens.set(id, (this.#gens.get(id) ?? 0) + 1)
        for (const v of views) this.#cache.delete(key(id, v.id))
        const at = this.#now().toISOString()
        for (const v of views) {
          deps.bus.publish(
            GLANCE_CHANGED.topic,
            { portal: id, view: v.id, at },
            { retain: GLANCE_CHANGED.retain },
          )
        }
      })
    }
  }

  /** A running portal's glyph and views; null for a portal this core doesn't run. */
  views(id: string): { glyph: Glyph; glance: GlanceView[] } | null {
    const plugin = this.#plugin(id)
    if (plugin === undefined) {
      const stand = this.#standIn(id)
      return stand === undefined ? null : standInViews(stand)
    }
    return sceneOf(plugin.manifest.scene, this.#deps.widgets.has(id))
  }

  /** One view's answer; null for an unknown portal or view. */
  async view(id: string, viewId: string): Promise<GlanceAnswer | null> {
    const plugin = this.#plugin(id)
    if (plugin === undefined) {
      const stand = this.#standIn(id)
      return stand === undefined ? null : standInAnswer(stand, viewId, this.#now())
    }
    const view = this.views(id)?.glance.find((v) => v.id === viewId)
    if (view === undefined) return null
    const k = key(id, viewId)
    const now = this.#now()
    const gen = this.#gens.get(id) ?? 0
    const cached = this.#cache.get(k)
    if (cached?.gen === gen && now.getTime() - cached.at < cached.ttl) return cached.answer
    const building = this.#building.get(k)
    if (building?.gen === gen) return await building.promise
    const next: Promise<GlanceAnswer> = this.#build(plugin, view, now)
      .then(({ answer, ok }) => {
        // An "<id>.updated" while it was built makes it old already: answer it, don't keep it.
        if ((this.#gens.get(id) ?? 0) === gen) {
          const ttl = ok ? GLANCE_FRESH_MS : GLANCE_RETRY_MS
          this.#cache.set(k, { answer, at: now.getTime(), gen, ttl })
        }
        return answer
      })
      .finally(() => {
        // A newer generation's build may have taken the place since: that one stays.
        if (this.#building.get(k)?.promise === next) this.#building.delete(k)
      })
    this.#building.set(k, { gen, promise: next })
    return await next
  }

  /**
   * The image a `still` view shows now: only the blob its current payload names, and only an
   * image (never a clip). Null when there is none.
   */
  async still(id: string, viewId: string): Promise<{ type: string; data: Uint8Array } | null> {
    const answer = await this.view(id, viewId)
    if (answer?.shape !== 'still') return null
    const blob = (answer.payload as { blob: string | null }).blob
    if (blob === null || !BLOB_ID.test(blob)) return null
    const signal = AbortSignal.timeout(GLANCE_TIMEOUT_MS * 5)
    const ctx = this.#deps.host.context(id, signal, { action: `${id}.glance`, via: 'assistant' })
    const found = await ctx.blobs.get(blob)
    if (found === null || !isImageBlobType(found.type)) return null
    return { type: found.type, data: found.data }
  }

  #plugin(id: string): PluginDef | undefined {
    return this.#deps.host.registry.plugins.find((p) => p.manifest.id === id)
  }

  #standIn(id: string): StandIn | undefined {
    return this.#deps.standIns?.find((s) => s.id === id)
  }

  async #build(
    plugin: PluginDef,
    view: GlanceView,
    now: Date,
  ): Promise<{ answer: GlanceAnswer; ok: boolean }> {
    const id = plugin.manifest.id
    const status = (await this.#deps.statuses.all()).get(id) ?? { state: 'ready' as const }
    const answer = (shape: GlanceShape, payload: unknown): GlanceAnswer => ({
      shape,
      portal: id,
      view: view.id,
      state: status.state,
      class: null,
      updatedAt: now.toISOString(),
      payload,
    })
    const hookFor = plugin.glance
    // The free line, or a portal that isn't ready: its state and daily line, no hook asked.
    const declared = plugin.manifest.scene?.glance?.some((v) => v.id === view.id) === true
    // Parsed like a hook's line, so a daily line is cut to the same 80 characters.
    const line = (dailyLine: string | null) =>
      answer('line', LinePayload.parse(freeLine(status, dailyLine)))
    // A card (ADR-0032) has no payload and asks no hook: the portal's own page draws it.
    if (declared && view.shape === 'card' && status.state === 'ready') {
      return { answer: answer('card', null), ok: true }
    }
    if (!declared || hookFor === null || status.state !== 'ready') {
      const daily = status.state === 'ready' ? await this.#dailyLine(plugin) : null
      return { answer: line(daily), ok: true }
    }
    // The portal's state stays its own (#206); the words say this view isn't answering.
    const notResponding = answer('line', freeLine({ state: 'failing', cause: '' }, null))
    const signal = AbortSignal.timeout(GLANCE_TIMEOUT_MS)
    let raw: unknown
    try {
      // As a call for the assistant: a hook that asks for AI is refused (#138).
      const ctx = this.#deps.host.context(id, signal, { action: `${id}.glance`, via: 'assistant' })
      raw = await abortable(Promise.resolve(hookFor(view.id, ctx)), signal)
    } catch (err) {
      // The plugin's id and the error's name only: what a hook reads is the owner's data.
      this.#deps.log.warn(
        { plugin: id, view: view.id, err: err instanceof Error ? err.name : 'unknown' },
        'glance view not responding',
      )
      return { answer: notResponding, ok: false }
    }
    if (raw === null) return { answer: line(null), ok: true }
    const parsed = GLANCE_PAYLOADS[view.shape].safeParse(raw)
    if (!parsed.success) {
      this.#deps.log.warn({ plugin: id, view: view.id }, 'glance payload is not its shape')
      return { answer: notResponding, ok: false }
    }
    return { answer: answer(view.shape, parsed.data), ok: true }
  }

  async #dailyLine(plugin: PluginDef): Promise<string | null> {
    const knows = plugin.knows
    if (knows === null) return null
    const id = plugin.manifest.id
    const { host, log } = this.#deps
    const line = await hook(host, log, id, 'dailyLine', (ctx) =>
      knows.dailyLine(ctx.dayOf(this.#now()), ctx),
    )
    const text = cleanLine(line, id, log)
    return text === '' ? null : text
  }
}

const key = (id: string, view: string) => `${id}\u0000${view}`
