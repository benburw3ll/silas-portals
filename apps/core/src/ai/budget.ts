// The AI caps (ADR-0008). Before a call, its worst-case cost is reserved against every cap, so
// calls running at the same time can't overshoot together; afterwards the real cost is recorded
// and the reservation freed. Raising a cap is the owner's decision, never a code change's.
import { ActionError } from '@widgetbutler/sdk'
import type { Logger } from '../log.ts'
import { Semaphore } from '../semaphore.ts'
import { dayKey } from '../time.ts'
import type { Ledger, Spend, UsageEntry } from './ledger.ts'

export interface Caps {
  dailyUsd: number
  monthlyUsd: number
  totalUsd: number
  /** What any one plugin may spend in a day. */
  callerDailyUsd: number
  /** A warning is logged, once a day, when the day's spend passes this share of the daily cap. */
  warnPct: number
}

export const DEFAULT_CAPS: Readonly<Caps> = {
  dailyUsd: 1,
  monthlyUsd: 5,
  totalUsd: 5,
  callerDailyUsd: 0.5,
  warnPct: 80,
}

/** Rounding slack, so a call that exactly reaches a cap is allowed. */
const EPSILON = 1e-9

export interface Reservation {
  readonly id: number
  readonly source: string
  readonly usd: number
}

export interface BudgetStatus {
  ledger: Ledger['kind']
  spend: Spend
  caps: Caps
  /** Worst-case cost of the calls running now. */
  reservedUsd: number
}

export interface BudgetOptions {
  ledger: Ledger
  log: Logger
  timeZone: () => string
  caps?: Readonly<Caps>
  now?: () => Date
}

export const formatUsd = (usd: number): string => `$${usd.toFixed(usd > 0 && usd < 0.01 ? 4 : 2)}`

export class Budget {
  readonly #ledger: Ledger
  readonly #log: Logger
  readonly #timeZone: () => string
  readonly #caps: Readonly<Caps>
  readonly #now: () => Date
  /** Reserving and settling take turns, so a reservation always sees every settled cost. */
  readonly #lock = new Semaphore(1)
  readonly #open = new Map<number, Reservation>()
  #nextId = 1
  /** Spend that happened but could not be recorded; counted until core restarts. */
  #unrecorded = 0
  #warnedDay: string | null = null

  constructor(opts: BudgetOptions) {
    this.#ledger = opts.ledger
    this.#log = opts.log
    this.#timeZone = opts.timeZone
    this.#caps = opts.caps ?? DEFAULT_CAPS
    this.#now = opts.now ?? (() => new Date())
  }

  get ledgerKind(): Ledger['kind'] {
    return this.#ledger.kind
  }

  /** Holds `usd` for `source`, or throws a 429 ActionError naming the cap it would pass. */
  reserve(source: string, usd: number): Promise<Reservation> {
    return this.#lock.run(async () => {
      const { spend, caps } = await this.#state()
      let held = 0
      let heldBySource = 0
      for (const r of this.#open.values()) {
        held += r.usd
        if (r.source === source) heldBySource += r.usd
      }
      const most = formatUsd(usd)
      const check = (spent: number, cap: number, what: string, when: string, after = '') => {
        if (spent + usd <= cap + EPSILON) return
        throw new ActionError(
          'ai_cap_reached',
          `This would pass the ${what} of ${formatUsd(cap)}: ${formatUsd(spent)} is spent or in ` +
            `progress ${when}, and this call could cost up to ${most}.${after}`,
          429,
        )
      }
      check(spend.today + held, caps.dailyUsd, 'daily AI cap', 'today', ' It resets at midnight.')
      check(spend.month + held, caps.monthlyUsd, 'monthly AI cap', 'this month')
      check(spend.total + held, caps.totalUsd, 'total AI cap', 'so far')
      check(
        (spend.todayBySource[source] ?? 0) + heldBySource,
        caps.callerDailyUsd,
        `daily AI cap for ${source}`,
        'today',
        ' It resets at midnight.',
      )
      const reservation = { id: this.#nextId++, source, usd }
      this.#open.set(reservation.id, reservation)
      return reservation
    })
  }

  /** Frees a reservation for a call that cost nothing. */
  release(reservation: Reservation): void {
    this.#open.delete(reservation.id)
  }

  /** Records what a call cost and frees its reservation. Never throws: the call happened. */
  settle(reservation: Reservation, entry: UsageEntry): Promise<void> {
    return this.#lock.run(async () => {
      try {
        await this.#ledger.record(entry, this.#timeZone())
      } catch (err) {
        this.#unrecorded += entry.usd
        this.#log.error(
          { err, usd: entry.usd, source: entry.source },
          'could not record an AI call; its cost counts against the caps until core restarts',
        )
      } finally {
        this.#open.delete(reservation.id)
      }
      await this.#warnIfNear()
    })
  }

  async status(): Promise<BudgetStatus> {
    const { spend, caps } = await this.#state()
    let reservedUsd = 0
    for (const r of this.#open.values()) reservedUsd += r.usd
    return { ledger: this.#ledger.kind, spend, caps, reservedUsd }
  }

  /** Spend so far, and core's caps lowered to any stricter shared ones. */
  async #state(): Promise<{ spend: Spend; caps: Caps }> {
    const [spend, shared] = await Promise.all([
      this.#ledger.spend(this.#now(), this.#timeZone()),
      this.#ledger.sharedCaps(),
    ])
    const caps = { ...this.#caps }
    for (const key of ['dailyUsd', 'monthlyUsd', 'totalUsd'] as const) {
      const other = shared[key]
      if (other !== undefined) caps[key] = Math.min(caps[key], other)
    }
    spend.today += this.#unrecorded
    spend.month += this.#unrecorded
    spend.total += this.#unrecorded
    return { spend, caps }
  }

  async #warnIfNear(): Promise<void> {
    try {
      const { spend, caps } = await this.#state()
      const day = dayKey(this.#now(), this.#timeZone())
      if (spend.today < (caps.dailyUsd * caps.warnPct) / 100 || this.#warnedDay === day) return
      this.#warnedDay = day
      this.#log.warn(
        { todayUsd: spend.today, dailyUsd: caps.dailyUsd },
        `AI spend today has passed ${String(caps.warnPct)}% of the daily cap`,
      )
    } catch (err) {
      this.#log.error({ err }, 'could not check AI spend against the caps')
    }
  }
}
