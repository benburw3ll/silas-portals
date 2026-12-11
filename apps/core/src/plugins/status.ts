// Each portal's state (#206): ready, needs setup with the one step to take, or failing with a
// cause, from its `status` hook. `cli doctor`, the hub and Silas all read it here. A hook derives
// the state from what its portal stored, so asking is cheap; still, core asks at most every
// STATUS_FRESH_MS, and again after the portal emits "<id>.updated", each within
// STATUS_TIMEOUT_MS. Logs carry the plugin's id, the state and the error's name, never the step
// or the cause.
import {
  cleanStatus,
  failing,
  NotSetUpError,
  needsSetup,
  READY,
  STATUS_TIMEOUT_MS,
  ActionError,
  type PluginDef,
  type PortalStatus,
} from '@silas/sdk'
import { abortable, timedOut } from '../abort.ts'
import type { EventBus } from '../events/bus.ts'
import type { Logger } from '../log.ts'
import type { PluginHost } from './host.ts'

/** A state younger than this is answered from memory. */
export const STATUS_FRESH_MS = 15_000

export const LATE_CAUSE = 'Its state check took longer than a second.'
export const BROKEN_CAUSE = "Its state check failed; the details are in core's log."
export const ODD_CAUSE = "Its state check answered something core can't read."

/** One running portal's state, as the hub and `cli doctor` list it. */
export interface PortalStatusView {
  id: string
  name: string
  status: PortalStatus
}

/**
 * Asks one portal's hook, within STATUS_TIMEOUT_MS. No hook: ready. A hook that throws
 * NotSetUpError reports needs setup with its step, and another ActionError failing with its
 * message; anything else, or an answer that isn't a status, is failing. `late` is set when the
 * hook ran out of time, so a cache can keep the last state it had instead.
 */
export async function checkStatus(
  host: Pick<PluginHost, 'context'> & Partial<Pick<PluginHost, 'serviceStatus'>>,
  plugin: PluginDef,
  log: Logger,
): Promise<{ status: PortalStatus; late: boolean }> {
  const id = plugin.manifest.id
  // A service that didn't start (ADR-0034) decides, whatever the portal stored.
  const held = host.serviceStatus?.(id) ?? null
  if (held !== null) return { status: held, late: false }
  const hook = plugin.status
  if (hook === null) return { status: READY, late: false }
  const signal = AbortSignal.timeout(STATUS_TIMEOUT_MS)
  try {
    // As a call for the assistant: a hook that asks for AI is refused (#138).
    const ctx = host.context(id, signal, { action: `${id}.portalStatus`, via: 'assistant' })
    const raw = await abortable(Promise.resolve(hook(ctx)), signal)
    const status = cleanStatus(raw)
    if (status !== null) return { status, late: false }
    log.warn({ plugin: id }, 'portal status is not a status')
    return { status: failing(ODD_CAUSE), late: false }
  } catch (err) {
    // Cleaned like an answer: one line, cut to the limit; an empty step or cause is odd.
    if (err instanceof NotSetUpError) {
      return { status: cleanStatus(needsSetup(err.step)) ?? failing(ODD_CAUSE), late: false }
    }
    if (err instanceof ActionError) {
      return { status: cleanStatus(failing(err.message)) ?? failing(ODD_CAUSE), late: false }
    }
    const late = timedOut(signal)
    // The plugin's id and the error's name only: what a hook reads is the owner's data.
    log.warn(
      { plugin: id, err: err instanceof Error ? err.name : 'unknown', late },
      'portal status check failed',
    )
    return { status: failing(late ? LATE_CAUSE : BROKEN_CAUSE), late }
  }
}

/** Every running portal's state, kept for STATUS_FRESH_MS (#206). */
export class PortalStatuses {
  readonly #host: Pick<PluginHost, 'context' | 'registry'> &
    Partial<Pick<PluginHost, 'serviceStatus'>>
  readonly #log: Logger
  readonly #now: () => number
  /** The last state of each portal, when it was asked, and the generation it was asked in. */
  readonly #known = new Map<string, { status: PortalStatus; at: number; gen: number }>()
  /** The check running now and the generation it began in: only a read of that one joins it. */
  readonly #asking = new Map<string, { gen: number; promise: Promise<PortalStatus> }>()
  /** Goes up with each "<id>.updated": a state asked in an older generation is asked again. */
  readonly #gens = new Map<string, number>()

  constructor(deps: {
    host: Pick<PluginHost, 'context' | 'registry'> & Partial<Pick<PluginHost, 'serviceStatus'>>
    log: Logger
    /** Asks a portal again after it emits "<id>.updated"; without it, only by age. */
    bus?: EventBus
    now?: () => number
  }) {
    this.#host = deps.host
    this.#log = deps.log
    this.#now = deps.now ?? (() => Date.now())
    for (const p of deps.host.registry.plugins) {
      if (p.status === null) continue
      const id = p.manifest.id
      // The known state stays, so a hook that is then late still has one to fall back on. An
      // event during a check makes that check's answer old too, so the next read asks again.
      deps.bus?.subscribe([`${id}.updated`], () => {
        this.#gens.set(id, this.#gen(id) + 1)
      })
    }
  }

  /** Every running portal's state, in the plugins' order. */
  async all(): Promise<ReadonlyMap<string, PortalStatus>> {
    const plugins = this.#host.registry.plugins
    const states = await Promise.all(plugins.map((p) => this.#of(p)))
    return new Map(plugins.map((p, i) => [p.manifest.id, states[i] ?? READY]))
  }

  /** Drops what is known, so the next look asks every portal again. */
  forget(): void {
    this.#known.clear()
  }

  /** The same, with each portal's name, for the hub. */
  async list(): Promise<PortalStatusView[]> {
    const all = await this.all()
    return this.#host.registry.plugins.map(({ manifest: m }) => ({
      id: m.id,
      name: m.name,
      status: all.get(m.id) ?? READY,
    }))
  }

  #gen(id: string): number {
    return this.#gens.get(id) ?? 0
  }

  #of(plugin: PluginDef): Promise<PortalStatus> {
    const id = plugin.manifest.id
    // A service that didn't start (ADR-0034) shows at once, never a cached state from before.
    const held = this.#host.serviceStatus?.(id) ?? null
    if (held !== null) return Promise.resolve(held)
    if (plugin.status === null) return Promise.resolve(READY)
    const known = this.#known.get(id)
    const gen = this.#gen(id)
    if (known?.gen === gen && this.#now() - known.at < STATUS_FRESH_MS) {
      return Promise.resolve(known.status)
    }
    const asking = this.#asking.get(id)
    if (asking?.gen === gen) return asking.promise
    const next: Promise<PortalStatus> = checkStatus(this.#host, plugin, this.#log)
      .then(({ status, late }) => {
        // A late hook keeps the state it last gave, unless that was "needs setup": right after
        // a connect, a slow check mustn't keep the portal's tools away.
        const kept =
          late && known !== undefined && known.status.state !== 'needs-setup'
            ? known.status
            : status
        if (known?.status.state !== kept.state) {
          this.#log.info({ plugin: id, state: kept.state }, 'portal state')
        }
        this.#known.set(id, { status: kept, at: this.#now(), gen })
        return kept
      })
      .finally(() => {
        // A newer generation's check may have taken the place since: that one stays.
        if (this.#asking.get(id)?.promise === next) this.#asking.delete(id)
      })
    this.#asking.set(id, { gen, promise: next })
    return next
  }
}
