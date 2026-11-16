// At most one `echo.switched` per switch per second (condition 5): a change inside the second
// waits for its end, and later ones collapse into the last state. A controller (or whoever the
// Echo hears) can flip a switch as fast as it likes; automations see one change a second at most.

/** The least time between two events for one switch. */
export const SWITCH_EVERY_MS = 1_000

export interface Timers {
  now: () => number
  /** Runs `run` after `ms`; answers what cancels it. */
  after: (ms: number, run: () => void) => () => void
}

export const realTimers: Timers = {
  now: () => Date.now(),
  after: (ms, run) => {
    const timer = setTimeout(run, ms)
    return () => {
      clearTimeout(timer)
    }
  },
}

/** Passes each switch's changes on, one a second at most, the last state winning. */
export class SwitchRate {
  readonly #send: (switchId: string, on: boolean) => void
  readonly #timers: Timers
  readonly #last = new Map<string, number>()
  readonly #waiting = new Map<string, { on: boolean; cancel: () => void }>()

  constructor(send: (switchId: string, on: boolean) => void, timers: Timers = realTimers) {
    this.#send = send
    this.#timers = timers
  }

  change(switchId: string, on: boolean): void {
    const waiting = this.#waiting.get(switchId)
    if (waiting !== undefined) {
      waiting.on = on
      return
    }
    const wait = (this.#last.get(switchId) ?? Number.NEGATIVE_INFINITY) + SWITCH_EVERY_MS
    const left = wait - this.#timers.now()
    if (left <= 0) {
      this.#pass(switchId, on)
      return
    }
    const entry = {
      on,
      cancel: this.#timers.after(left, () => {
        this.#waiting.delete(switchId)
        this.#pass(switchId, entry.on)
      }),
    }
    this.#waiting.set(switchId, entry)
  }

  #pass(switchId: string, on: boolean): void {
    this.#last.set(switchId, this.#timers.now())
    this.#send(switchId, on)
  }

  /** Drops what waits: the bridge stops. */
  close(): void {
    for (const { cancel } of this.#waiting.values()) cancel()
    this.#waiting.clear()
  }
}
