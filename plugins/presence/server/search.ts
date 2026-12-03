// The search for the phone (O46, ADR-0087 decision 2): the owner presses "Find my phone",
// switches the phone's Wi-Fi off and on, and the device that left and came back is the phone.
//
// It sweeps the hub's own network (./probe.ts) and remembers who answers, then sweeps again every
// few seconds for three minutes at most. Windows lists a device that left until a sweep has asked
// it again and it didn't answer, so the first reads of the first ten seconds only settle who is
// there (a device the table still held from before drops out); after that a device "stopped
// answering" when two sweeps in a row don't list it. Removing table entries needs admin rights, so
// the sweeps' own answers are all it judges by.
//
// What it holds lives in this process's memory for the search only: every device's hardware
// address and address, until the step is settled. Then only the found device's stays, for the
// owner's keep, until the three minutes end. Its answers hold a step and nothing else; its log
// lines a step or an error's name. Never an address, a hardware address or a count of devices.
import { ActionError, type PluginContext, type PluginLogger } from '@silas/sdk'
import { SEARCH_MS, type Search, type SearchStep } from '../contract.ts'
import type { Neighbour } from './probe.ts'

/** How often a search sweeps again. */
export const REREAD_MS = 5_000
/** How long the first reads only settle who is there. */
export const SETTLE_SEARCH_MS = 10_000
/** Sweeps in a row that don't list a device before it counts as gone. */
const GONE_AFTER = 2

/** The search's clock and timer; tests pass a fake that they move by hand. */
export interface SearchClock {
  now(): number
  /** Runs `run` once after `ms`; answers what cancels it. */
  after(ms: number, run: () => Promise<void>): () => void
}

export const realClock: SearchClock = {
  now: () => Date.now(),
  after: (ms, run) => {
    const timer = setTimeout(() => {
      void run()
    }, ms)
    // A search never keeps core running.
    timer.unref()
    return () => {
      clearTimeout(timer)
    }
  },
}

/**
 * Sweeps the hub's own network: every device there, in memory. `prefer`: the named devices'
 * stored addresses, so it asks the same adapter as the check (hubNetwork).
 */
export type Sweep = (signal: AbortSignal, prefer: readonly string[]) => Promise<Neighbour[]>

/** One search while it watches. */
interface Watch {
  readonly startedAt: number
  readonly abort: AbortController
  /** The named devices' stored addresses, handed to each sweep. */
  readonly prefer: readonly string[]
  /** Still settling who is there. */
  settling: boolean
  /** The devices it watches leave, by hardware address: each one's missed sweeps in a row. */
  readonly base: Map<string, number>
  /** Devices that joined or dropped out before one left: never read as the phone's new address. */
  readonly known: Set<string>
  /** The device that left, once one did. */
  departed: string | null
  cancel: (() => void) | null
}

const errorName = (err: unknown) => (err instanceof Error ? err.name : typeof err)
const WATCHING: readonly SearchStep[] = ['turn-wifi-off', 'turn-wifi-on', 'found']

export class PhoneSearch {
  #step: SearchStep = 'off'
  #watch: Watch | null = null
  #found: Neighbour | null = null
  #deadline = 0
  #expiry: (() => void) | null = null
  #log: PluginLogger | null = null
  readonly #sweep: Sweep | null
  readonly #clock: SearchClock
  readonly #every: number

  constructor(deps: { sweep: Sweep | null; clock: SearchClock; everyMs?: number }) {
    this.#sweep = deps.sweep
    this.#clock = deps.clock
    this.#every = deps.everyMs ?? REREAD_MS
  }

  /** Where the search stands: a step and nothing else. */
  status(): Search {
    this.#expireIfDue()
    return { step: this.#step }
  }

  /** The found device while the search stands at found; null otherwise. */
  found(): Neighbour | null {
    this.#expireIfDue()
    return this.#step === 'found' ? this.#found : null
  }

  /** Ends any search and forgets all it held: a pause, a keep. */
  clear(): void {
    this.#end('off')
  }

  /**
   * Sweeps, remembers who answers and starts watching. One at a time: refused while one watches.
   * The caller refuses it while paused.
   */
  async start(ctx: PluginContext, prefer: readonly string[] = []): Promise<Search> {
    this.#expireIfDue()
    if (this.#step === 'turn-wifi-off' || this.#step === 'turn-wifi-on') {
      throw new ActionError('busy', 'A search is already on.', 409)
    }
    this.#end('off')
    this.#log = ctx.log
    const sweep = this.#sweep
    if (sweep === null) {
      this.#end('none')
      return this.status()
    }
    const startedAt = this.#clock.now()
    const watch: Watch = {
      startedAt,
      abort: new AbortController(),
      prefer,
      settling: true,
      base: new Map(),
      known: new Set(),
      departed: null,
      cancel: null,
    }
    this.#watch = watch
    this.#deadline = startedAt + SEARCH_MS
    // Set before the first sweep, so a second press meanwhile is refused.
    this.#step = 'turn-wifi-off'
    let first: Neighbour[]
    try {
      first = await sweep(AbortSignal.any([ctx.signal, watch.abort.signal]), watch.prefer)
    } catch (err) {
      // A pause meanwhile already ended it.
      if (this.#watch !== watch) return this.status()
      this.#end('off')
      ctx.log.warn({ error: errorName(err) }, 'presence search sweep failed')
      throw new ActionError('sweep_failed', "The home network couldn't be read; try again.", 503)
    }
    if (this.#watch !== watch) return this.status()
    for (const n of first) watch.base.set(n.mac, 0)
    if (watch.base.size === 0) this.#end('none')
    else {
      ctx.log.info({ step: this.#step }, 'presence search step')
      this.#next(watch)
    }
    return this.status()
  }

  #next(watch: Watch): void {
    watch.cancel = this.#clock.after(this.#every, () => this.#read(watch))
  }

  async #read(watch: Watch): Promise<void> {
    if (this.#watch !== watch || this.#expireIfDue() || this.#sweep === null) return
    let now: Neighbour[]
    try {
      now = await this.#sweep(watch.abort.signal, watch.prefer)
    } catch (err) {
      if (this.#watch !== watch) return
      this.#log?.warn({ error: errorName(err) }, 'presence search sweep failed')
      this.#next(watch)
      return
    }
    if (this.#watch !== watch || this.#expireIfDue()) return
    const seen = new Map<string, string>()
    for (const n of now) if (!seen.has(n.mac)) seen.set(n.mac, n.ip)
    this.#judge(watch, seen)
  }

  /** One sweep's answers, by hardware address, against what the search holds. */
  #judge(watch: Watch, seen: ReadonlyMap<string, string>): void {
    if (watch.settling) {
      // A device the table held from before drops out here: only who answers throughout stays.
      for (const mac of [...watch.base.keys()]) {
        if (!seen.has(mac)) {
          watch.base.delete(mac)
          watch.known.add(mac)
        }
      }
      for (const mac of seen.keys()) if (!watch.base.has(mac)) watch.known.add(mac)
      if (this.#clock.now() - watch.startedAt >= SETTLE_SEARCH_MS) {
        watch.settling = false
        if (watch.base.size === 0) {
          this.#end('none')
          return
        }
      }
      this.#next(watch)
      return
    }
    const departed = watch.departed
    if (departed !== null) {
      const ip = seen.get(departed)
      if (ip !== undefined) {
        this.#end('found', { mac: departed, ip })
        return
      }
      // It left, and a hardware address never seen in this search came instead.
      for (const mac of seen.keys()) {
        if (!watch.base.has(mac) && !watch.known.has(mac)) {
          this.#end('rotating')
          return
        }
      }
    } else {
      for (const mac of seen.keys()) if (!watch.base.has(mac)) watch.known.add(mac)
    }
    const gone: string[] = []
    for (const [mac, missed] of watch.base) {
      if (mac === departed) continue
      const next = seen.has(mac) ? 0 : missed + 1
      watch.base.set(mac, next)
      if (next >= GONE_AFTER) gone.push(mac)
    }
    const [one] = gone
    if (departed === null && gone.length === 1 && one !== undefined) {
      watch.departed = one
      this.#step = 'turn-wifi-on'
      this.#log?.info({ step: this.#step }, 'presence search step')
    } else if (gone.length > 0) {
      // More than one device left.
      this.#end('unclear')
      return
    }
    this.#next(watch)
  }

  /** Ends a search past its three minutes; true when it did. */
  #expireIfDue(): boolean {
    if (!WATCHING.includes(this.#step) || this.#clock.now() < this.#deadline) return false
    this.#end('expired')
    return true
  }

  /** Settles the step, stops watching and forgets all but a found device. */
  #end(step: SearchStep, found: Neighbour | null = null): void {
    const watch = this.#watch
    this.#watch = null
    if (watch !== null) {
      watch.cancel?.()
      watch.abort.abort()
      watch.base.clear()
      watch.known.clear()
    }
    this.#expiry?.()
    this.#expiry = null
    this.#found = found
    const was = this.#step
    this.#step = step
    if (step === 'found') {
      // The found device is forgotten when the three minutes end, kept or not.
      this.#expiry = this.#clock.after(Math.max(0, this.#deadline - this.#clock.now()), () => {
        this.#expireIfDue()
        return Promise.resolve()
      })
    }
    if (step !== was) this.#log?.info({ step }, 'presence search step')
  }
}
