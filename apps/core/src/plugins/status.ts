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
  host: Pick<PluginHost, 'context'>,
  plugin: PluginDef,
  log: Logger,
): Promise<{ status: PortalStatus; late: boolean }> {
  const hook = plugin.status
  if (hook === null) return { status: READY, late: false }
  const id = plugin.manifest.id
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
    if (err instanceof NotSetUpError) return { status: needsSetup(err.step), late: false }
    if (err instanceof ActionError) return { status: failing(err.message), late: false }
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
  readonly #host: Pick<PluginHost, 'context' | 'registry'>
  readonly #log: Logger
  readonly #now: () => number
  readonly #known = new Map<string, { status: PortalStatus; at: number }>()
  readonly #asking = new Map<string, Promise<PortalStatus>>()

  constructor(deps: {
    host: Pick<PluginHost, 'context' | 'registry'>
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
      // Kept until asked again, so a hook that is then late still has a state to fall back on.
      deps.bus?.subscribe([`${id}.updated`], () => {
        const known = this.#known.get(id)
        if (known !== undefined) this.#known.set(id, { ...known, at: -Infinity })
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

  #of(plugin: PluginDef): Promise<PortalStatus> {
    if (plugin.status === null) return Promise.resolve(READY)
    const id = plugin.manifest.id
    const known = this.#known.get(id)
    if (known !== undefined && this.#now() - known.at < STATUS_FRESH_MS) {
      return Promise.resolve(known.status)
    }
    const asking = this.#asking.get(id)
    if (asking !== undefined) return asking
    const next = checkStatus(this.#host, plugin, this.#log)
      .then(({ status, late }) => {
        // A late hook keeps the state it last gave, if it gave one.
        const kept = late && known !== undefined ? known.status : status
        if (known?.status.state !== kept.state) {
          this.#log.info({ plugin: id, state: kept.state }, 'portal state')
        }
        this.#known.set(id, { status: kept, at: this.#now() })
        return kept
      })
      .finally(() => this.#asking.delete(id))
    this.#asking.set(id, next)
    return next
  }
}
