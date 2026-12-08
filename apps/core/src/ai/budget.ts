// The AI caps (ADR-0008). Before a call, its worst-case cost is reserved against every cap, so
// calls running at the same time can't overshoot together; afterwards the real cost is recorded
// and the reservation freed. The caps are the home's setting (caps.ts), read on every
// reservation; raising one is the owner's decision, never a code change's.
import { ActionError } from '@silas/sdk'
import type { Logger } from '../log.ts'
import { Semaphore } from '../semaphore.ts'
import { dayKey } from '../time.ts'
import { DEFAULT_CAPS, raisesCaps, type Caps } from './caps.ts'
import type { Ledger, Spend, UsageEntry } from './ledger.ts'

export { DEFAULT_CAPS, type Caps }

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
  /** Fixed caps (tests), or how to read the home's caps on every use. Default: DEFAULT_CAPS. */
  caps?: Readonly<Caps> | (() => Promise<Caps>)
  now?: () => Date
}

export const formatUsd = (usd: number): string => `$${usd.toFixed(usd > 0 && usd < 0.01 ? 4 : 2)}`

/**
 * Which cap a refusal from `reserve` names (#1439): the month's, the total, else a day's (the
 * home's or a caller's). Read from the sentence below, which only this file writes, so a door can
 * say it in plain words with no figure or caller name.
 */
export function capWindow(message: string): 'day' | 'month' | 'total' {
  if (message.includes('monthly AI cap')) return 'month'
  if (message.includes('total AI cap')) return 'total'
  return 'day'
}

export class Budget {
  readonly #ledger: Ledger
  readonly #log: Logger
  readonly #timeZone: () => string
  readonly #caps: () => Promise<Caps>
  readonly #now: () => Date
  /** Reserving and settling take turns, so a reservation always sees every settled cost. */
  readonly #lock = new Semaphore(1)
  readonly #open = new Map<number, Reservation>()
  #nextId = 1
  /** Spend that happened but could not be recorded; counted until core restarts. */
  #unrecorded = 0
  #warnedDay: string | null = null
  #warnedMonth: string | null = null
  /** The caps last read, to log a change once. */
  #seen: Caps | null = null

  constructor(opts: BudgetOptions) {
    this.#ledger = opts.ledger
    this.#log = opts.log
    this.#timeZone = opts.timeZone
    const caps = opts.caps ?? DEFAULT_CAPS
    this.#caps = typeof caps === 'function' ? caps : () => Promise.resolve({ ...caps })
    this.#now = opts.now ?? (() => new Date())
  }

  get ledgerKind(): Ledger['kind'] {
    return this.#ledger.kind
  }

  /**
   * Holds `usd` for `source`, or throws a 429 ActionError naming the cap it would pass (capWindow
   * reads which, for a door that says it in plain words).
   */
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
      // No total cap is the owner's choice (and the default); the total is still counted.
      if (caps.totalUsd !== null) check(spend.total + held, caps.totalUsd, 'total AI cap', 'so far')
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

  /** The caps as the home has them now; a change since the last read is logged. */
  async caps(): Promise<Caps> {
    const caps = await this.#caps()
    this.#noteCaps(caps)
    return caps
  }

  /** Spend so far, and the caps as the home has them now. */
  async #state(): Promise<{ spend: Spend; caps: Caps }> {
    const caps = await this.caps()
    const spend = await this.#ledger.spend(this.#now(), this.#timeZone())
    spend.today += this.#unrecorded
    spend.month += this.#unrecorded
    spend.total += this.#unrecorded
    return { spend, caps }
  }

  /** Logs a change of caps once, with the old and new values; a raise as a warning. */
  #noteCaps(caps: Caps): void {
    const before = this.#seen
    this.#seen = { ...caps }
    if (before === null || sameCaps(before, caps)) return
    const raised = raisesCaps(before, caps)
    this.#log[raised ? 'warn' : 'info'](
      { from: before, to: caps },
      raised ? 'the AI caps were raised' : 'the AI caps were changed',
    )
  }

  async #warnIfNear(): Promise<void> {
    try {
      const { spend, caps } = await this.#state()
      const day = dayKey(this.#now(), this.#timeZone())
      const month = day.slice(0, 7)
      if (nearCap(spend.today, caps.dailyUsd, caps.warnPct) && this.#warnedDay !== day) {
        this.#warnedDay = day
        this.#log.warn(
          { todayUsd: spend.today, dailyUsd: caps.dailyUsd },
          `AI spend today has passed ${String(caps.warnPct)}% of the daily cap`,
        )
      }
      if (nearCap(spend.month, caps.monthlyUsd, caps.warnPct) && this.#warnedMonth !== month) {
        this.#warnedMonth = month
        this.#log.warn(
          { monthUsd: spend.month, monthlyUsd: caps.monthlyUsd },
          `AI spend this month has passed ${String(caps.warnPct)}% of the monthly cap`,
        )
      }
    } catch (err) {
      this.#log.error({ err }, 'could not check AI spend against the caps')
    }
  }
}

/** Whether `spent` has reached the warning share of `cap` (a $0 cap needs no warning). */
export const nearCap = (spent: number, cap: number, warnPct: number): boolean =>
  cap > 0 && spent >= (cap * warnPct) / 100

const sameCaps = (a: Caps, b: Caps): boolean =>
  a.dailyUsd === b.dailyUsd &&
  a.monthlyUsd === b.monthlyUsd &&
  a.totalUsd === b.totalUsd &&
  a.callerDailyUsd === b.callerDailyUsd &&
  a.warnPct === b.warnPct
